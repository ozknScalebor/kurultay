import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { stateDirFor } from '../../src/config.js';
import { DesktopService } from '../../src/desktop/service.js';
import type { LocalProject, LocalReviewState } from '../../src/desktop/local-review.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * A local review in the desktop service: a project open in the app, on this computer – no GitLab.
 * What is not committed yet (new files too), or the branch against a target branch; the reviewer
 * (a model of the test, by a script) reads and comments; nothing of it goes into the project or
 * the user's git staging. A fix is applied to its file, all of them at once, and put back by
 * Discard; a finding without a fix goes to the agent of a session.
 */

const home = tmpProject({}, { prefix: 'k-desktop-local-review-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const MATH = `export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function avg(list) {
  let sum = 0;
  for (const x of list) sum += x;
  return sum / list.length;
}
`;

type Get = { project: LocalProject; review: LocalReviewState | null };
type Applied = LocalReviewState & { done: number; skipped: Array<{ id: string; why: string }> };

describe('desktop service: a local review', () => {
  let mock: MockServerHandle;
  let script: (step: number, req: MockRequest) => MockReply | undefined;
  const briefs: Array<{ system: string; task: string }> = [];
  /** the agent of a session waits while this is set */
  let agentHeld: Promise<void> | undefined;
  const svcs: DesktopService[] = [];
  let svc: DesktopService;
  let proj = '';
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const comment = (path: string, line: number, severity: string, text: string, extra: Record<string, unknown> = {}) => call('review_comment', { path, line, severity, comment: text, ...extra });
  const service = () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
    svcs.push(s);
    return s;
  };
  const get = () => svc.call('local.get', { root: proj }) as Promise<Get>;
  const ended = () => until(async () => {
    const r = await get();
    return r.review && r.review.status !== 'running' ? r.review : undefined;
  }, 120_000, 'the end of the local review');
  const staged = () => g(proj, 'diff', '--cached', '--name-only').trim();
  const status = () => g(proj, 'status', '--porcelain=v1', '--untracked-files=all');

  before(async () => {
    mock = await startMockServer([
      {
        id: 'reviewer',
        quality: 'good',
        tools: true,
        ctx: 65_536,
        handler: (r) => {
          const system = r.messages[0]?.content ?? '';
          const review = reviewerTurn(r, /You review a change in a project/, script, (brief) => briefs.push({ system: brief, task: brief }));
          if (review) return review;
          if (agentHeld && /You are working with the user in a conversation/.test(system)) return { content: 'thinking', after: agentHeld };
          return undefined;
        },
      },
    ]);
    // a project with a dev branch, a feature branch made from it with a commit, and work not committed:
    // a changed file, a new file, and a change the user staged
    proj = tmpProject({ 'src/math.js': MATH, 'README.md': '# app\n', 'test.js': "import { clamp } from './src/math.js';\nif (clamp(5, 0, 3) !== 3) throw new Error('clamp');\n" }, { prefix: 'k-local-review-proj-' });
    g(proj, 'init', '-q', '-b', 'dev');
    g(proj, 'add', '.');
    g(proj, 'commit', '-qm', 'one');
    g(proj, 'checkout', '-q', '-b', 'feature/avg');
    writeFileSync(join(proj, 'src/math.js'), MATH.replace('return sum / list.length;', 'return list.length ? sum / list.length : 0;'));
    g(proj, 'commit', '-qam', 'avg of nothing');
    writeFileSync(join(proj, 'src/math.js'), MATH.replace('return sum / list.length;', 'return list.length ? sum / list.length : 0;').replace('  return Math.min(Math.max(value, min), max);', '  if (min > max) return value;\n  return Math.min(Math.max(value, min), min);'));
    writeFileSync(join(proj, 'src/new.js'), 'export const twice = (x) => x * 3;\n');
    writeFileSync(join(proj, 'README.md'), '# app\n\nMath helpers.\n');
    g(proj, 'add', 'README.md');
    svc = service();
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
    await svc.call('projects.add', { path: proj });
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
  });

  it('lists the open projects with their branch, how many files are changed, and the branch to compare with', async () => {
    const plain = tmpProject({ 'a.txt': 'a' }, { prefix: 'k-local-review-plain-' });
    await svc.call('projects.add', { path: plain });
    const list = (await svc.call('local.list', {})) as LocalProject[];
    const p = list.find((x) => x.root === proj)!;
    assert.deepEqual([p.git, p.branch, p.changed, p.target, p.running], [true, 'feature/avg', 3, 'dev', false]);
    assert.deepEqual(p.branches, ['dev']);
    const q = list.find((x) => x.root === plain)!;
    assert.deepEqual([q.git, q.changed, q.branches], [false, 0, []]);
    await svc.call('projects.remove', { path: plain });
    // a folder without git cannot be reviewed locally – it says why
    await svc.call('projects.add', { path: plain });
    svc.call('local.start', { root: plain });
    const failed = await until(async () => {
      const r = (await svc.call('local.get', { root: plain })) as Get;
      return r.review?.status === 'failed' ? r.review : undefined;
    }, 30_000, 'the failed review');
    assert.match(failed.error ?? '', /not a git repository/);
    await svc.call('projects.remove', { path: plain });
  });

  it('what is not committed: the new file too, line by line; findings stay here – nothing in the project, the staging untouched', async () => {
    const before = status();
    assert.equal(staged(), 'README.md');
    script = (step) =>
      [
        comment('src/math.js', 3, 'major', 'The upper bound is `min`: clamp(5, 0, 3) gives 0.', { suggestion: '  return Math.min(Math.max(value, min), max);' }),
        comment('src/new.js', 1, 'minor', 'twice multiplies by 3.', { suggestion: 'export const twice = (x) => x * 2;' }),
        comment('src/math.js', 2, 'minor', 'Swapped bounds return the value unclamped; say why or swap them.'),
        call('finish', { summary: 'clamp has the wrong upper bound; twice is wrong.' }),
      ][step];
    const st = (await svc.call('local.start', { root: proj })) as LocalReviewState;
    assert.equal(st.status, 'running');
    const r = await ended();
    assert.equal(r.status, 'done', r.error);
    assert.match(r.agent ?? '', /^Test agent \(OpenCode\) /, 'the agent of the settings');
    assert.equal(r.summary, 'clamp has the wrong upper bound; twice is wrong.\n\nProjede kullanıldığı yer bulunamayan yeni metotlar: `twice` (src/new.js:1)');
    assert.deepEqual(r.scope, { kind: 'uncommitted' });
    assert.equal(r.branch, 'feature/avg');
    assert.equal(r.base, g(proj, 'rev-parse', 'HEAD').trim(), 'what is not committed: against HEAD');
    // the change: the staged README, the changed file, the new file – not the commit of the branch
    assert.deepEqual(r.files.map((f) => [f.path, f.status, f.added, f.removed]), [
      ['README.md', 'modified', 2, 0],
      ['src/math.js', 'modified', 2, 1],
      ['src/new.js', 'added', 1, 0],
    ]);
    const math = r.files.find((f) => f.path === 'src/math.js')!;
    assert.deepEqual(math.rows.filter((x) => x.kind !== 'ctx'), [
      { kind: 'hunk', text: '@@ -1,5 +1,6 @@' },
      { kind: 'del', old: 2, text: '  return Math.min(Math.max(value, min), max);' },
      { kind: 'add', line: 2, text: '  if (min > max) return value;' },
      { kind: 'add', line: 3, text: '  return Math.min(Math.max(value, min), min);' },
    ]);
    assert.deepEqual(r.findings.map((f) => [f.id, f.path, f.line, f.severity, f.state, f.text, !!f.suggestion]), [
      ['f1', 'src/math.js', 3, 'major', 'open', '  return Math.min(Math.max(value, min), min);', true],
      ['f2', 'src/new.js', 1, 'minor', 'open', 'export const twice = (x) => x * 3;', true],
      ['f3', 'src/math.js', 2, 'minor', 'open', '  if (min > max) return value;', false],
    ]);
    // the reviewer was told what it looks at, with the lines numbered as the files are now
    const brief = briefs.at(-1)!;
    assert.match(brief.system, /\(what is not committed yet\); you do not change it/);
    assert.match(brief.task, /Review this change of the project: what is not committed yet\./);
    assert.match(brief.task, /\+ {4}3 {4}return Math\.min\(Math\.max\(value, min\), min\);/);
    assert.match(brief.task, /### src\/new\.js \(new file\)/);
    // nothing of the review in the project, the user's staging as it was
    assert.equal(status(), before);
    assert.equal(staged(), 'README.md');
    assert.ok(!existsSync(join(proj, '.kurultay')));
    const listed = ((await svc.call('local.list', {})) as LocalProject[]).find((x) => x.root === proj)!;
    assert.deepEqual(listed.review && [listed.review.status, listed.review.findings, listed.review.open], ['done', 3, 3]);
  });

  it('Apply: a fix in its file; the findings below move with it; one without a fix, or applied twice, says so', async () => {
    const was = readFileSync(join(proj, 'src/math.js'), 'utf8');
    // a fix of two lines for the line above the others: they move down by one
    script = (step) => [comment('src/math.js', 2, 'minor', 'Swap the bounds.', { suggestion: '  if (min > max) [min, max] = [max, min];\n  // swapped' }), comment('src/math.js', 3, 'major', 'Upper bound.', { suggestion: '  return Math.min(Math.max(value, min), max);' }), call('finish', { summary: 'two' })][step];
    // another agent for this one review
    await assert.rejects(svc.call('local.start', { root: proj, agent: 'openhands' }), /no such agent: openhands/);
    await svc.call('local.start', { root: proj, agent: 'qwen' });
    const r = await ended();
    assert.match(r.agent ?? '', /^Test agent \(Qwen Code\) /);
    const a = (await svc.call('local.apply', { root: proj, finding: 'f1' })) as LocalReviewState;
    assert.equal(readFileSync(join(proj, 'src/math.js'), 'utf8'), was.replace('  if (min > max) return value;', '  if (min > max) [min, max] = [max, min];\n  // swapped'));
    assert.deepEqual(a.findings.map((f) => [f.id, f.state, f.line, f.reviewedLine]), [['f1', 'applied', 2, 2], ['f2', 'open', 4, 3]]);
    await assert.rejects(svc.call('local.apply', { root: proj, finding: 'f1' }), /applied already/);
    // the moved finding is applied on its new line
    await svc.call('local.apply', { root: proj, finding: 'f2' });
    assert.match(readFileSync(join(proj, 'src/math.js'), 'utf8'), /\/\/ swapped\n {2}return Math\.min\(Math\.max\(value, min\), max\);\n\}/);
    await assert.rejects(svc.call('local.apply', { root: proj, finding: 'nope' }), /no such finding/);
    // Discard: the file as it was before the first fix, the findings open on their reviewed lines
    const d = (await svc.call('local.discard', { root: proj })) as LocalReviewState & { restored: string[]; kept: string[] };
    assert.deepEqual([d.restored, d.kept], [['src/math.js'], []]);
    assert.equal(readFileSync(join(proj, 'src/math.js'), 'utf8'), was);
    assert.deepEqual(d.findings.map((f) => [f.id, f.state, f.line]), [['f1', 'open', 2], ['f2', 'open', 3]]);
    await assert.rejects(svc.call('local.discard', { root: proj }), /no fix of this review is applied/);
    // nothing with a fix left to apply
    await svc.call('local.apply', { root: proj, finding: 'f1' });
    await svc.call('local.apply', { root: proj, finding: 'f2' });
    await assert.rejects(svc.call('local.applyAll', { root: proj }), /no open finding has a fix to apply/);
    await svc.call('local.discard', { root: proj });
    assert.equal(readFileSync(join(proj, 'src/math.js'), 'utf8'), was);
    assert.equal(r.findings.length, 2);
  });

  it('Apply all: every open fix, from the bottom up; a line changed since the review is named and left; Discard leaves a file changed after the fix', async () => {
    const math = readFileSync(join(proj, 'src/math.js'), 'utf8');
    const neu = readFileSync(join(proj, 'src/new.js'), 'utf8');
    script = (step) =>
      [
        comment('src/math.js', 2, 'minor', 'Swap.', { suggestion: '  if (min > max) [min, max] = [max, min];' }),
        comment('src/math.js', 3, 'major', 'Upper bound.', { suggestion: '  return Math.min(Math.max(value, min), max);' }),
        comment('src/new.js', 1, 'minor', 'Times two.', { suggestion: 'export const twice = (x) => x * 2;' }),
        comment('src/math.js', 9, 'nit', 'No fix here.'),
        call('finish', { summary: 'three fixes' }),
      ][step];
    await svc.call('local.start', { root: proj });
    await ended();
    // the user changes the line of the fix in new.js before applying
    writeFileSync(join(proj, 'src/new.js'), 'export const twice = (x) => x + x + x;\n');
    const all = (await svc.call('local.applyAll', { root: proj })) as Applied;
    assert.equal(all.done, 2);
    assert.deepEqual(all.skipped.map((x) => [x.id, x.why]), [['f3', 'line 1 of src/new.js changed since the review – review again']]);
    assert.equal(readFileSync(join(proj, 'src/math.js'), 'utf8'), math.replace('  if (min > max) return value;\n  return Math.min(Math.max(value, min), min);', '  if (min > max) [min, max] = [max, min];\n  return Math.min(Math.max(value, min), max);'));
    assert.deepEqual(all.findings.map((f) => f.state), ['applied', 'applied', 'open', 'open']);
    // again: only the one left, still not applied
    const again = (await svc.call('local.applyAll', { root: proj })) as Applied;
    assert.deepEqual([again.done, again.skipped.map((x) => x.id)], [0, ['f3']]);
    // a line of the user's after the fix: Discard names the file and leaves it
    writeFileSync(join(proj, 'src/math.js'), `${readFileSync(join(proj, 'src/math.js'), 'utf8')}// mine\n`);
    const d = (await svc.call('local.discard', { root: proj })) as LocalReviewState & { restored: string[]; kept: string[] };
    assert.deepEqual([d.restored, d.kept], [[], ['src/math.js']]);
    assert.match(readFileSync(join(proj, 'src/math.js'), 'utf8'), /\/\/ mine\n$/);
    // put back as the test had it
    writeFileSync(join(proj, 'src/math.js'), math);
    writeFileSync(join(proj, 'src/new.js'), neu);
  });

  it('Apply all where spaces count (Python): a fix written without the line\'s indentation gets it; one of several lines that reaches the line of another finding is left open and named; one with the lines below it in it is no fix', async () => {
    const root = tmpProject({ 'average.py': '' }, { prefix: 'k-local-review-py-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    const code = ['import sqlite3', '', '', 'def average(values):', '    total = 0', '    for i in range(len(values) + 1):', '        total += values[i]', '    return total / len(values)', '', '', 'def find_node(path, name):', '    con = sqlite3.connect(path)', '    cur = con.execute("SELECT id FROM nodes WHERE name = \'%s\'" % name)', '    return cur.fetchone()[0]', ''];
    writeFileSync(join(root, 'average.py'), code.join('\n'));
    await svc.call('projects.add', { path: root });
    // as a model gave them (the real ones of 2026-12-26): every fix at the very left, the one for line 12 with what lines 13 and 14 do
    const said: string[] = [];
    script = (step, req) => {
      said[step] = String(req.messages.at(-1)?.content ?? '');
      return [
        comment('average.py', 6, 'major', 'One step too many.', { suggestion: 'for i in range(len(values)):' }),
        comment('average.py', 8, 'major', 'An empty list.', { suggestion: 'if not values:\n    raise ValueError("empty")\nreturn total / len(values)' }),
        comment('average.py', 12, 'minor', 'The connection stays open.', { suggestion: 'with sqlite3.connect(path) as con:\n    cur = con.execute("SELECT id FROM nodes WHERE name = ?", (name,))\n    return next(iter(cur.fetchone()), None)' }),
        comment('average.py', 13, 'blocker', 'SQL injection.', { suggestion: 'cur = con.execute("SELECT id FROM nodes WHERE name = ?", (name,))' }),
        comment('average.py', 14, 'major', 'No such node.', { suggestion: 'row = cur.fetchone()\nreturn row[0] if row else None' }),
        comment('average.py', 11, 'minor', 'No help text.', { suggestion: 'def find_node(path, name):\n    """The id of a node."""\n    con = sqlite3.connect(path)' }),
        // … the one for line 12 once more, as it can be put in; a third time there is nothing to it
        comment('average.py', 12, 'minor', 'The connection stays open.', { suggestion: 'con = sqlite3.connect(path)\ncon.row_factory = sqlite3.Row\ncur = con.execute("SELECT id FROM nodes WHERE name = ?", (name,))' }),
        comment('average.py', 12, 'minor', 'The connection stays open.', { suggestion: 'con = sqlite3.connect(path)' }),
        call('finish', { summary: 'six' }),
      ][step];
    };
    const review = async () => ((await svc.call('local.get', { root })) as Get).review;
    await svc.call('local.start', { root });
    const r = await until(async () => { const x = await review(); return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    // what the person sees first: Apply all, and the file is one Python can still read
    const all = (await svc.call('local.applyAll', { root })) as Applied;
    const fixed = ['import sqlite3', '', '', 'def average(values):', '    total = 0', '    for i in range(len(values)):', '        total += values[i]', '    if not values:', '        raise ValueError("empty")', '    return total / len(values)', '', '', 'def find_node(path, name):', '    con = sqlite3.connect(path)', '    cur = con.execute("SELECT id FROM nodes WHERE name = ?", (name,))', '    row = cur.fetchone()', '    return row[0] if row else None', ''];
    assert.equal(readFileSync(join(root, 'average.py'), 'utf8'), fixed.join('\n'));
    assert.equal(r.findings.find((f) => f.line === 6)!.suggestion, '    for i in range(len(values)):', 'shown as it is applied');
    // (its line 12 would be there twice: Fix with AI is offered for it instead)
    assert.equal(r.findings.find((f) => f.line === 11)!.suggestion, undefined);
    assert.equal(said[6], 'Taken: average.py:11. Its suggestion was left out: it has line 12 in it, which stays in the file.');
    assert.equal(said[3], 'Taken: average.py:12. Its suggestion was left out: it has line 13 in it, which stays in the file.');
    assert.deepEqual(said.slice(7, 9), ['Taken: the suggestion for average.py:12.', 'You already gave this comment on this line. Its suggestion was left out: it is line 12 as it is already: con = sqlite3.connect(path) – give the same comment once more, with that line as it should be in the suggestion, or with none.']);
    assert.equal(r.findings.length, 6);
    assert.equal(all.done, 4);
    // (line 13 now: two lines came in above it)
    assert.deepEqual(all.skipped, [{ id: 'f3', why: 'line 14 of average.py: its fix has several lines and may do the work of the ones below it once more – look at it before you apply it' }]);
    // asked once more: still not beside the ones that are in the file now
    const again = (await svc.call('local.applyAll', { root })) as Applied;
    assert.deepEqual([again.done, again.skipped.map((x) => x.id)], [0, ['f3']]);
    await svc.call('local.discard', { root });
    assert.equal(readFileSync(join(root, 'average.py'), 'utf8'), code.join('\n'));
    // the other way round: that one first, by itself – then the ones whose lines it may have rewritten are left
    await svc.call('local.apply', { root, finding: 'f3' });
    const rest = (await svc.call('local.applyAll', { root })) as Applied;
    assert.equal(rest.done, 2);
    assert.deepEqual(rest.skipped, [['f5', 18], ['f4', 17]].map(([id, line]) => ({ id, why: `line ${line} of average.py: a fix for this line or one above it is in the file and may have done its work – look at it before you apply it` })));
    // a fix that ends with its own line only adds some before it (f2): the one below it is applied with it
    assert.match(readFileSync(join(root, 'average.py'), 'utf8'), /\n {4}if not values:\n {8}raise ValueError\("empty"\)\n {4}return total \/ len\(values\)\n/);
    // a finding the agent has is worked on there, one that was passed over is a line that fix may rewrite all the same: it waits
    await svc.call('local.discard', { root });
    const { session } = (await svc.call('local.toAgent', { root, finding: 'f4' })) as { session: string };
    await until(async () => !((await svc.call('sessions.get', { id: session })) as { running: boolean }).running, 60_000, 'the session turn');
    for (const finding of ['f1', 'f2', 'f5']) await svc.call('local.skip', { root, finding });
    const ids = async () => { const x = (await svc.call('local.applyAll', { root })) as Applied; return [x.done, x.skipped.map((k) => k.id)]; };
    assert.deepEqual(await ids(), [0, ['f3']]);
    await svc.call('local.skip', { root, finding: 'f4' });
    assert.deepEqual(await ids(), [0, ['f3']]);
    await svc.call('projects.remove', { path: root });
  });

  it('Apply all: a guard before its own line and the fix of the line below it, the same lines of another file, two fixes for one line; a review of an earlier Kurultay gets the indentation when it is applied', async () => {
    const root = tmpProject({ 'a.py': '', 'b.py': '', 'c.py': '' }, { prefix: 'k-local-review-lines-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    const code = ['def f(a, b):', '    c = a / b', '    d = c * 2', '    return d', ''];
    for (const f of ['a.py', 'b.py']) writeFileSync(join(root, f), code.join('\n'));
    writeFileSync(join(root, 'c.py'), 'a = 1\nb = 2\nc = 3\nfor i in range(9):\n    t += 2\n');
    await svc.call('projects.add', { path: root });
    script = (step) =>
      [
        comment('a.py', 2, 'major', 'Zero.', { suggestion: 'if not b:\n    return 0\nc = a / b' }),
        comment('a.py', 3, 'minor', 'Three.', { suggestion: 'd = c * 3' }),
        comment('b.py', 1, 'nit', 'No help text.', { suggestion: 'def f(a, b):\n    """Halves."""\n    # by b' }),
        comment('b.py', 4, 'major', 'First words.', { suggestion: 'print(d)\nreturn d' }),
        comment('b.py', 4, 'major', 'Other words.', { suggestion: 'print(d)\nreturn d' }),
        comment('b.py', 3, 'nit', 'Why twice?'),
        // (it does what the line of a finding in another file does)
        comment('c.py', 1, 'nit', 'More.', { suggestion: 'a = 1\nprint(a)\nd = c * 2' }),
        // the fix of the line below is in the one above it: only that one goes in
        comment('c.py', 4, 'major', 'Too far.', { suggestion: 'for x in v:\n    t += x' }),
        comment('c.py', 5, 'major', 'With it.', { suggestion: '    t += x' }),
        call('finish', { summary: 'nine' }),
      ][step];
    await svc.call('local.start', { root });
    const r = await until(async () => { const x = ((await svc.call('local.get', { root })) as Get).review; return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    assert.equal(r.findings.length, 9);
    const all = (await svc.call('local.applyAll', { root })) as Applied;
    assert.equal(readFileSync(join(root, 'c.py'), 'utf8'), 'a = 1\nprint(a)\nd = c * 2\nb = 2\nc = 3\nfor i in range(9):\n    t += x\n');
    assert.equal(readFileSync(join(root, 'a.py'), 'utf8'), ['def f(a, b):', '    if not b:', '        return 0', '    c = a / b', '    d = c * 3', '    return d', ''].join('\n'));
    assert.equal(readFileSync(join(root, 'b.py'), 'utf8'), ['def f(a, b):', '    """Halves."""', '    # by b', '    c = a / b', '    d = c * 2', '    print(d)', '    return d', ''].join('\n'));
    assert.deepEqual([all.done, all.skipped], [6, [
      { id: 'f5', why: 'line 6 of b.py: a fix for this line or one above it is in the file and may have done its work – look at it before you apply it' },
      { id: 'f8', why: 'line 6 of c.py: its fix has several lines and may do the work of the ones below it once more – look at it before you apply it' },
    ]]);
    await svc.call('local.discard', { root });
    for (const finding of ['f1', 'f2', 'f4', 'f5']) await svc.call('local.skip', { root, finding });
    await svc.call('local.apply', { root, finding: 'f3' });
    await svc.call('local.discard', { root });
    await svc.call('local.skip', { root, finding: 'f2', on: false });
    // (as an earlier Kurultay kept it)
    const kept = join(stateDirFor(root), 'local-review.json');
    writeFileSync(kept, readFileSync(kept, 'utf8').replace('"    d = c * 3"', '"d = c * 3"'));
    assert.ok(readFileSync(kept, 'utf8').includes('"d = c * 3"'));
    await svc.call('local.apply', { root, finding: 'f2' });
    assert.equal(readFileSync(join(root, 'a.py'), 'utf8'), code.join('\n').replace('c * 2', 'c * 3'));
    await svc.call('projects.remove', { path: root });
  });

  it('a fix that only adds lines would take its line away: it is code to read in the comment, the reviewer is told and may repeat the line; one that stands further in as a whole is put in where its line stands; a review of an earlier Kurultay, too', async () => {
    const root = tmpProject({ 'stats.py': '' }, { prefix: 'k-local-review-adds-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    const code = ['def read_config(path):', '    f = open(path)', '    data = f.read()', '    return eval(data)', '', '', 'def find_user(conn, name):', '    cur = conn.execute("SELECT id FROM users")', '    return cur.fetchone()[0]', '', '', 'class Cache:', '    def fill(self, key):', '        self.store[key] = self.load(key)', ''];
    writeFileSync(join(root, 'stats.py'), code.join('\n'));
    await svc.call('projects.add', { path: root });
    // as a model gave them (the real ones of 2026-12-26)
    const said: string[] = [];
    script = (step, req) => {
      said[step] = String(req.messages.at(-1)?.content ?? '');
      return [
        comment('stats.py', 4, 'blocker', 'eval runs the file.', { suggestion: '        import ast\n        return ast.literal_eval(data)' }),
        comment('stats.py', 9, 'major', 'The connection stays open.', { suggestion: 'conn.close()' }),
        comment('stats.py', 14, 'major', 'It grows for ever.', { suggestion: 'if len(self.store) > 100:\n    self.store.clear()' }),
        // … that one once more, with its line in it; the one before it still without
        comment('stats.py', 14, 'major', 'It grows for ever.', { suggestion: 'if len(self.store) > 100:\n    self.store.clear()\nself.store[key] = self.load(key)' }),
        comment('stats.py', 9, 'major', 'The connection stays open.', { suggestion: 'conn.commit()\nconn.close()' }),
        call('finish', { summary: 'three' }),
      ][step];
    };
    const review = async () => ((await svc.call('local.get', { root })) as Get).review;
    await svc.call('local.start', { root });
    const r = await until(async () => { const x = await review(); return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    // what the person sees first: Apply all, and no line of the file is lost
    const all = (await svc.call('local.applyAll', { root })) as Applied;
    const adds = '        if len(self.store) > 100:\n            self.store.clear()\n        self.store[key] = self.load(key)';
    const fixed = [...code.slice(0, 3), '    import ast', '    return ast.literal_eval(data)', ...code.slice(4, 13), adds, ''];
    assert.equal(readFileSync(join(root, 'stats.py'), 'utf8'), fixed.join('\n'));
    const gone = 'Its suggestion was left out: it takes the place of line 9, and too little of that line is in it: return cur.fetchone()[0] – if that line is to stay, give the same comment once more, with it in the suggestion, too, changed or as it is.';
    assert.deepEqual(said.slice(1), [
      'Taken: stats.py:4.',
      `Taken: stats.py:9. ${gone}`,
      `Taken: stats.py:14. ${gone.replace('line 9', 'line 14').replace('return cur.fetchone()[0]', 'self.store[key] = self.load(key)')}`,
      'Taken: the suggestion for stats.py:14.',
      `You already gave this comment on this line. ${gone}`,
    ]);
    assert.deepEqual(r.findings.map((f) => [f.line, f.body, f.suggestion]), [
      [4, 'eval runs the file.', '    import ast\n    return ast.literal_eval(data)'],
      [9, 'The connection stays open.\n\n```\nconn.commit()\nconn.close()\n```', undefined],
      [14, 'It grows for ever.', adds],
    ]);
    assert.deepEqual([all.done, all.skipped], [2, []]);
    await assert.rejects(svc.call('local.apply', { root, finding: 'f2' }), /this finding has no fix to apply – send it to the agent/);
    await svc.call('local.discard', { root });
    // (as an earlier Kurultay kept it: with the fix as the model wrote it)
    const kept = join(stateDirFor(root), 'local-review.json');
    const st = JSON.parse(readFileSync(kept, 'utf8')) as LocalReviewState;
    Object.assign(st.findings[0]!, { suggestion: '        import ast\n        return ast.literal_eval(data)' });
    Object.assign(st.findings[1]!, { body: 'The connection stays open.', suggestion: '    conn.close()' });
    writeFileSync(kept, JSON.stringify(st));
    assert.deepEqual((await review())!.findings.slice(1, 2).map((f) => [f.body, f.suggestion]), [['The connection stays open.\n\n```\n    conn.close()\n```', undefined]]);
    await svc.call('local.applyAll', { root });
    assert.equal(readFileSync(join(root, 'stats.py'), 'utf8'), fixed.join('\n'));
    await svc.call('projects.remove', { path: root });
  });

  it('a fix for the head of a method that a line further down cannot work with – one the change does not show – is no fix to apply: its code is read in the comment', async () => {
    const stats = (head: string) => `${head}\n${Array.from({ length: 8 }, (_, i) => `    # step ${i + 1}`).join('\n')}\n    for r in rows:\n        found.append(r)\n    return found\n`;
    const root = tmpProject({ 'stats.py': stats('def best(rows, found):') }, { prefix: 'k-local-review-head-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    writeFileSync(join(root, 'stats.py'), stats('def best(rows, found=[]):'));
    await svc.call('projects.add', { path: root });
    let steps: MockReply[] = [];
    let said: string[] = [];
    script = (step, req) => {
      said[step] = String(req.messages.at(-1)?.content ?? '');
      return steps[step];
    };
    const refused = comment('stats.py', 1, 'blocker', 'One list for all calls.', { suggestion: 'def best(rows, found=None):' });
    const get = async () => ((await svc.call('local.get', { root })) as Get).review;
    const review = async (...all: typeof steps) => {
      steps = [...all, call('finish', { summary: 'one' })];
      said = [];
      await svc.call('local.start', { root });
      return until(async () => { const x = await get(); return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    };
    const r = await review(refused);
    assert.match(said[1]!, /^Taken: stats\.py:1\. Its suggestion was left out: with it found may be empty, and line 11, which stays in the file, needs it: found\.append\(r\) – /);
    const asCode = 'One list for all calls.\n\n```\ndef best(rows, found=None):\n```';
    assert.deepEqual(r.findings.map((f) => [f.body, f.suggestion]), [[asCode, undefined]]);
    await assert.rejects(svc.call('local.applyAll', { root }));
    // (a review of an earlier Kurultay still has it as a fix to apply)
    const kept = join(stateDirFor(root), 'local-review.json');
    const st = JSON.parse(readFileSync(kept, 'utf8')) as LocalReviewState;
    Object.assign(st.findings[0]!, { body: 'One list for all calls.', suggestion: 'def best(rows, found=None):' });
    writeFileSync(kept, JSON.stringify(st));
    assert.deepEqual((await get())!.findings.map((f) => [f.body, f.suggestion]), [[asCode, undefined]]);
    // the reviewer takes it back, as it was told it may: the comment stands without that code; once more says nothing new
    const plain = comment('stats.py', 1, 'blocker', 'One list for all calls.');
    const back = await review(refused, plain, plain);
    assert.deepEqual(said.slice(2), ['Taken: stats.py:1, without a suggestion.', 'You already gave this comment on this line.']);
    assert.deepEqual(back.findings.map((f) => [f.body, f.suggestion]), [['One list for all calls.', undefined]]);
    await svc.call('projects.remove', { path: root });
  });

  it('a name renamed in two comments, one for each of its lines: neither fix works alone, so none is one to apply – whichever came first, and in a review of an earlier Kurultay, too', async () => {
    const root = tmpProject({ 'store.py': 'pass\n' }, { prefix: 'k-local-review-pair-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    writeFileSync(join(root, 'store.py'), 'class Store:\n    def get(self, id):\n        return self.db.get(id)\n');
    await svc.call('projects.add', { path: root });
    const fixes = ['    def get(self, order_id):', '        return self.db.get(order_id)'];
    const [head, body] = fixes.map((suggestion, i) => comment('store.py', 2 + i, 'minor', `id hides Python's own (${i + 1}).`, { suggestion }));
    const get = async () => ((await svc.call('local.get', { root })) as Get).review;
    const as = [1, 2].map((i) => [i + 1, `id hides Python's own (${i}).\n\n\`\`\`\n${fixes[i - 1]}\n\`\`\``, undefined]);
    for (const [first, second, told] of [
      [head!, body!, /^Taken: store\.py:3\. Its suggestion was left out: it uses order_id, which only the suggestion for line 2 brings in, and that one was left out – /],
      [body!, head!, /^Taken: store\.py:2\. Its suggestion was left out: with it id is gone, .*, or with none\. So was the one for line 3: only this one brings in a name that is used there\.$/],
    ] as const) {
      let said = '';
      script = (step, req) => {
        if (step === 2) said = String(req.messages.at(-1)?.content ?? '');
        return [first, second, call('finish', { summary: 'two' })][step];
      };
      await svc.call('local.start', { root });
      const r = await until(async () => { const x = await get(); return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
      assert.match(said, told);
      assert.deepEqual(r.findings.map((f) => [f.line, f.body, f.suggestion]).toSorted((a, b) => Number(a[0]) - Number(b[0])), as);
      const kept = join(stateDirFor(root), 'local-review.json');
      const st = JSON.parse(readFileSync(kept, 'utf8')) as LocalReviewState;
      for (const f of st.findings) Object.assign(f, { body: `id hides Python's own (${f.line - 1}).`, suggestion: fixes[f.line - 2] });
      writeFileSync(kept, JSON.stringify(st));
      assert.deepEqual((await get())!.findings.map((f) => [f.line, f.body, f.suggestion]).toSorted((a, b) => Number(a[0]) - Number(b[0])), as);
    }
    await svc.call('projects.remove', { path: root });
  });

  it('files git writes with CRLF (core.autocrlf, as Git for Windows sets it): the changed line is one line, not the whole file', async () => {
    const lf = Array.from({ length: 30 }, (_, i) => `int v${i + 1};`).join('\n') + '\n';
    const root = tmpProject({ 'a.c': lf }, { prefix: 'k-local-review-crlf-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    execFileSync('git', ['config', 'core.autocrlf', 'true'], { cwd: root });
    execFileSync('git', ['config', 'core.safecrlf', 'true'], { cwd: root });
    // (one file as git checked it out, one new one an agent's tool wrote with LF)
    writeFileSync(join(root, 'a.c'), lf.replaceAll('\n', '\r\n').replace('int v7;', 'long v7;'));
    writeFileSync(join(root, 'b.c'), 'int b;\n');
    await svc.call('projects.add', { path: root });
    script = (step) => [comment('a.c', 7, 'major', 'Too long.', { suggestion: 'short v7;' }), call('finish', { summary: 'one' })][step];
    await svc.call('local.start', { root });
    const r = await until(async () => { const x = ((await svc.call('local.get', { root })) as Get).review; return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    assert.deepEqual([r.status, r.error, r.added, r.removed, r.files.map((f) => [f.path, f.added, f.removed])], ['done', undefined, 2, 1, [['a.c', 1, 1], ['b.c', 1, 0]]]);
    await svc.call('local.apply', { root, finding: 'f1' });
    assert.equal(readFileSync(join(root, 'a.c'), 'utf8'), lf.replaceAll('\n', '\r\n').replace('int v7;', 'short v7;'));
    await svc.call('projects.remove', { path: root });
  });

  it('a comment on a line beside the change stands on the nearest one – without its fix, which is for the other line', async () => {
    const root = tmpProject({ 'a.js': Array.from({ length: 20 }, (_, i) => `const a${i + 1} = ${i + 1};`).join('\n') + '\n' }, { prefix: 'k-local-review-beside-' });
    g(root, 'init', '-q');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'base');
    writeFileSync(join(root, 'a.js'), readFileSync(join(root, 'a.js'), 'utf8').replace('const a10 = 10;', 'const a10 = 0;'));
    await svc.call('projects.add', { path: root });
    const said: string[] = [];
    script = (step, req) => {
      said[step] = String(req.messages.at(-1)?.content ?? '');
      return [comment('a.js', 15, 'major', 'Wrong number.', { suggestion: 'const a15 = 0;' }), call('finish', { summary: 'one' })][step];
    };
    await svc.call('local.start', { root });
    const r = await until(async () => { const x = ((await svc.call('local.get', { root })) as Get).review; return x && x.status !== 'running' ? x : undefined; }, 60_000, 'the review');
    assert.deepEqual(r.findings.map((f) => [f.line, f.suggestion]), [[13, undefined]]);
    assert.match(said[1]!, /^Taken: a\.js:13 \(line 15 is not in the change; the comment stands on the nearest line of it\)\. Its suggestion was left out: it is for another line\.$/);
    await svc.call('projects.remove', { path: root });
  });

  it('notes on a local review: the project\'s own (not a merge request\'s); given when it starts, a later one when its turn ends – it reviews again', async () => {
    await svc.call('reviews.addNote', { root: proj, text: 'Mind the empty list' });
    await svc.call('reviews.addNote', { id: '7!1', text: 'A merge request note' });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const later: string[] = [];
    script = (step, r) => {
      const last = String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
      if (/^\[Kurultay\] The person added a note to this review while you worked/.test(last)) {
        if (step === 0) later.push(last);
        return [comment('src/new.js', 1, 'minor', 'twice multiplies by 3 (from the note).'), call('finish', { summary: 'With the note: two problems.' })][step];
      }
      return [comment('src/math.js', 3, 'major', 'Upper bound (noted review).'), { ...call('finish', { summary: 'first look' }), after: held } as MockReply][step];
    };
    const n0 = briefs.length;
    await svc.call('local.start', { root: proj });
    await until(async () => ((await get()).review?.findings.length === 1 ? true : undefined), 60_000, 'the first finding');
    const task = briefs.slice(n0).map((b) => b.task).join('\n');
    assert.match(task, /Notes from the person who asked for this review – follow them[^\n]*\n- Mind the empty list(\n|$)/);
    assert.doesNotMatch(task, /A merge request note/, 'a merge request\'s notes are its own');
    await svc.call('reviews.addNote', { root: proj, text: 'Check new.js too' });
    release();
    const r = await ended();
    assert.equal(later.length, 1);
    assert.match(later[0], /- Check new\.js too/);
    assert.deepEqual([r.findings.map((f) => f.path), r.summary], [['src/math.js', 'src/new.js'], 'With the note: two problems.\n\nProjede kullanıldığı yer bulunamayan yeni metotlar: `twice` (src/new.js:1)']);
    await svc.call('local.discard', { root: proj }).catch(() => undefined);
    for (const n of (await svc.call('reviews.notes', { root: proj })) as Array<{ id: string }>) await svc.call('reviews.removeNote', { root: proj, note: n.id });
    assert.deepEqual(await svc.call('reviews.notes', { root: proj }), []);
  });

  it('a finding without a fix goes to the agent: a session of the project gets it, the next one goes to the same session', async () => {
    script = (step) => [comment('src/math.js', 2, 'minor', 'Swapped bounds return the value unclamped.'), comment('src/new.js', 1, 'minor', 'twice multiplies by 3.'), call('finish', { summary: 'two' })][step];
    await svc.call('local.start', { root: proj });
    await ended();
    const sent = (await svc.call('local.toAgent', { root: proj, finding: 'f1' })) as LocalReviewState & { session: string };
    assert.ok(sent.session);
    assert.deepEqual(sent.findings.map((f) => [f.state, f.session]), [['sent', sent.session], ['open', undefined]]);
    const sess = (await svc.call('sessions.get', { id: sent.session })) as { project: string; turns: Array<{ text: string }> };
    assert.equal(sess.project, proj);
    assert.match(sess.turns.at(-1)!.text, /^A review of the changes not committed yet found this:\n\nsrc\/math\.js:2 \(minor\) – Swapped bounds return the value unclamped\.\n\nWeigh it first: [^]*\n\nWrite your answer in Turkish\.$/);
    const n = sess.turns.length;
    await until(async () => !((await svc.call('sessions.get', { id: sent.session })) as { running: boolean }).running, 120_000, 'the session turn');
    const second = (await svc.call('local.toAgent', { root: proj, finding: 'f2' })) as LocalReviewState & { session: string };
    assert.equal(second.session, sent.session, 'the same session');
    const s2 = await until(async () => {
      const x = (await svc.call('sessions.get', { id: sent.session })) as { running: boolean; turns: Array<{ text: string }> };
      return !x.running && x.turns.length === n + 1 ? x : undefined;
    }, 120_000, 'the second turn');
    assert.match(s2.turns[n]!.text, /src\/new\.js:1 \(minor\) – twice multiplies by 3\./);
    // the agent may have changed the files: the test puts them back
    g(proj, 'checkout', '--', 'src/math.js');
  });

  it('while a session works in the folder no fix is applied or put back', async () => {
    script = (step) => [comment('src/math.js', 3, 'major', 'Upper bound.', { suggestion: '  return Math.min(Math.max(value, min), max);' }), call('finish', { summary: 'one' })][step];
    writeFileSync(join(proj, 'src/math.js'), MATH.replace('return sum / list.length;', 'return list.length ? sum / list.length : 0;').replace('  return Math.min(Math.max(value, min), max);', '  if (min > max) return value;\n  return Math.min(Math.max(value, min), min);'));
    await svc.call('local.start', { root: proj });
    await ended();
    let release!: () => void;
    agentHeld = new Promise<void>((r) => (release = r));
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is avg defined?' })) as { id: string };
    await until(async () => ((await svc.call('sessions.get', { id })) as { running: boolean }).running, 30_000, 'the session runs');
    await assert.rejects(svc.call('local.apply', { root: proj, finding: 'f1' }), /a session works in this folder now/);
    await assert.rejects(svc.call('local.applyAll', { root: proj }), /a session works in this folder now/);
    agentHeld = undefined;
    release();
    await svc.call('sessions.stop', { id });
    await until(async () => !((await svc.call('sessions.get', { id })) as { running: boolean }).running, 60_000, 'the session ends');
    await svc.call('local.apply', { root: proj, finding: 'f1' });
    await svc.call('local.discard', { root: proj });
  });

  it('this branch against a target: the commits of the branch and what is not committed; an unknown target says so', async () => {
    script = (step) => [call('finish', { summary: 'fine' })][step];
    await svc.call('local.start', { root: proj, scope: 'branch', target: 'dev' });
    const r = await ended();
    assert.equal(r.status, 'done', r.error);
    assert.deepEqual(r.scope, { kind: 'branch', target: 'dev' });
    assert.equal(r.base, g(proj, 'rev-parse', 'dev').trim(), 'where the branch left dev');
    const math = r.files.find((f) => f.path === 'src/math.js')!;
    // the branch's commit (avg of nothing) and the change not committed (clamp) are both in it
    assert.ok(math.rows.some((x) => x.kind === 'add' && /list\.length \? sum/.test(x.text)));
    assert.ok(math.rows.some((x) => x.kind === 'add' && /if \(min > max\)/.test(x.text)));
    assert.match(briefs.at(-1)!.task, /the branch feature\/avg against dev, with what is not committed yet/);
    svc.call('local.start', { root: proj, scope: 'branch', target: 'nope' });
    const bad = await ended();
    assert.deepEqual([bad.status, bad.error], ['failed', 'there is no branch nope here']);
    svc.call('local.start', { root: proj, scope: 'branch', target: '' });
    assert.equal((await ended()).error, 'choose the branch to compare with');
  });

  it('nothing changed: a review says so without a model; Stop ends a running one and keeps it as stopped', async () => {
    const clean = tmpProject({ 'a.js': 'export const a = 1;\n' }, { prefix: 'k-local-review-clean-' });
    g(clean, 'init', '-q', '-b', 'main');
    g(clean, 'add', '.');
    g(clean, 'commit', '-qm', 'one');
    await svc.call('projects.add', { path: clean });
    const asked = briefs.length;
    svc.call('local.start', { root: clean });
    const r = await until(async () => {
      const x = (await svc.call('local.get', { root: clean })) as Get;
      return x.review && x.review.status !== 'running' ? x.review : undefined;
    }, 30_000, 'the review of nothing');
    assert.deepEqual([r.status, r.files.length, r.summary], ['done', 0, 'Nothing is changed that is not committed.']);
    assert.equal(briefs.length, asked, 'no model was asked');
    await svc.call('projects.remove', { path: clean });
    // a review that runs: Stop, and the next start is a new one
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    script = (step) => [{ content: '', toolCall: { name: 'read_file', args: { path: 'src/math.js' } }, after: held } as MockReply, call('finish', { summary: 'late' })][step];
    await svc.call('local.start', { root: proj });
    await until(async () => (await get()).review?.phase === 'reviewing', 60_000, 'reviewing');
    await assert.rejects(svc.call('local.apply', { root: proj, finding: 'f1' }), /the review still runs/);
    assert.equal(((await svc.call('local.start', { root: proj })) as LocalReviewState).startedAt, (await get()).review!.startedAt, 'a second start is the running one');
    assert.deepEqual(await svc.call('local.stop', { root: proj }), { ok: true });
    release();
    const st = await ended();
    assert.deepEqual([st.status, st.error], ['stopped', 'stopped']);
    assert.deepEqual(await svc.call('local.stop', { root: proj }), { ok: false });
    // the review is forgotten on request; the files stay
    await svc.call('local.remove', { root: proj });
    assert.equal((await get()).review, null);
  });

  it('the app closed while a review ran: it is shown as stopped, with why', async () => {
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    script = (step) => [comment('src/math.js', 3, 'major', 'Upper bound.'), { content: '', toolCall: { name: 'read_file', args: { path: 'src/math.js' } }, after: held } as MockReply, call('finish', { summary: 'x' })][step];
    const one = service();
    await one.call('local.start', { root: proj });
    await until(async () => ((await one.call('local.get', { root: proj })) as Get).review?.findings.length === 1, 60_000, 'one finding');
    await one.dispose();
    release();
    svc = service();
    const r = ((await svc.call('local.get', { root: proj })) as Get).review!;
    assert.deepEqual([r.status, r.findings.length], ['stopped', 1]);
  });

  it('Apply and Discard keep a file in its own encoding: Windows-1254 (Turkish) with CRLF, UTF-8 with a BOM – every other byte as it was', async () => {
    // Windows-1254 written by hand: ü=0xFC ş=0xFE ı=0xFD ğ=0xF0 İ=0xDD Ş=0xDE ç=0xE7 ö=0xF6
    const enc = (t: string) => Buffer.from([...t].map((ch) => ({ ü: 0xfc, ş: 0xfe, ı: 0xfd, ğ: 0xf0, İ: 0xdd, Ş: 0xde, ç: 0xe7, ö: 0xf6 } as Record<string, number>)[ch] ?? ch.charCodeAt(0)));
    const legacy = enc('// Müşteri toplamı hesaplanır\r\npublic class Hesap {\r\n  int toplam(int a, int b) { return a - b; }\r\n  String ad() { return "Ödeme"; }\r\n}\r\n'
      .replace('Ö', 'O'));
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Notlar\nİşlem sayısı: 3\nyanlış satır\n', 'utf8')]);
    writeFileSync(join(proj, 'src/Hesap.java'), legacy);
    writeFileSync(join(proj, 'NOTLAR.md'), bom);
    script = (step) =>
      [
        comment('src/Hesap.java', 3, 'major', 'Toplam çıkarıyor.', { suggestion: '  int toplam(int a, int b) { return a + b; } // düzeltildi: şimdi toplar' }),
        comment('NOTLAR.md', 3, 'minor', 'Yazım.', { suggestion: 'doğru satır' }),
        comment('src/Hesap.java', 4, 'nit', 'Euro işareti.', { suggestion: '  String ad() { return "€ Ödeme ☃"; }' }),
        call('finish', { summary: 'üç' }),
      ][step];
    await svc.call('local.start', { root: proj });
    const r = await ended();
    // the reviewer saw the Turkish letters, not U+FFFD
    assert.equal(r.findings.find((f) => f.path === 'src/Hesap.java' && f.line === 3)?.text.replace(/\r$/, ''), '  int toplam(int a, int b) { return a - b; }');
    assert.ok(briefs.at(-1)!.task.includes('// Müşteri toplamı hesaplanır'), 'the change is shown with its Turkish letters');
    const f1 = r.findings.find((f) => f.path === 'src/Hesap.java' && f.line === 3)!.id;
    const f2 = r.findings.find((f) => f.path === 'NOTLAR.md')!.id;
    const f3 = r.findings.find((f) => f.path === 'src/Hesap.java' && f.line === 4)!.id;
    await svc.call('local.apply', { root: proj, finding: f1 });
    const after1 = readFileSync(join(proj, 'src/Hesap.java'));
    assert.deepEqual(after1, enc('// Müşteri toplamı hesaplanır\r\npublic class Hesap {\r\n  int toplam(int a, int b) { return a + b; } // düzeltildi: şimdi toplar\r\n  String ad() { return "Odeme"; }\r\n}\r\n'), 'the fix in Windows-1254, CRLF kept, the other lines byte for byte');
    await svc.call('local.apply', { root: proj, finding: f2 });
    assert.deepEqual(readFileSync(join(proj, 'NOTLAR.md')), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Notlar\nİşlem sayısı: 3\ndoğru satır\n', 'utf8')]), 'the BOM stays');
    // a character Windows-1254 has no byte for: said, and the file is left alone
    await assert.rejects(svc.call('local.apply', { root: proj, finding: f3 }), /"☃" cannot be written in this file: it is Windows-1254/);
    assert.deepEqual(readFileSync(join(proj, 'src/Hesap.java')), after1);
    // Discard: the bytes as they were
    await svc.call('local.discard', { root: proj });
    assert.deepEqual(readFileSync(join(proj, 'src/Hesap.java')), legacy);
    assert.deepEqual(readFileSync(join(proj, 'NOTLAR.md')), bom);
    rmSync(join(proj, 'src/Hesap.java'));
    rmSync(join(proj, 'NOTLAR.md'));
  });
});
