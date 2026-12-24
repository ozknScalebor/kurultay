import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, gitOf, handOn, issue, lines, localProject, repoUrl, SECOND, session, svc, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { allowWhenAsked, conversationOf, fromServer, nodeCmd, noKurultay, onServer, panel, runCmd, say, turnsDone, write, goOnWith } from './jira-scenario-kit.js';

/**
 * Manual, from start to merge request, as a developer does it: the issue is handed over in Run's window (Manual), the
 * agent works in the conversation, the developer looks at what it did in the Git panel and the Changes window, says
 * more when it is not what they wanted, tries it in their IDE, commits in the Git panel – asked once for the branch –
 * and presses Create merge request. After each: what the server got – the branch, its commits and files – the merge
 * request and the comment on the issue.
 */

useJiraKit();

describe('Jira Manual, start to merge request', () => {
  it('the agent does it; the developer commits it in the Git panel beside the conversation; the first Commit asks for the branch; Create merge request asks nothing – their commit goes to the merge request as they wrote it, named by it', async () => {
    fake.issues.push(issue('ABC-70', 'Show the clamp range', 'clamp() should say its range in a comment and in RANGE.md.'));
    ctl.script = (user, step) => {
      if (!/ABC-70: Show the clamp range/.test(user)) return undefined;
      return [write('RANGE.md', '# clamp\n\nThe value is kept between lo and hi.\n'), write('src/range.js', 'export const RANGE = [0, 100];\n')][step] ?? say('RANGE.md and src/range.js are written.');
    };
    await svc.call('jira.run', { key: 'ABC-70', source: fromServer(repoUrl(), 'main'), mode: 'manual', note: 'Keep it short' });
    const sid = await conversationOf('ABC-70');
    const s1 = await turnsDone(sid, 1);
    assert.match(s1.turns[0].text, /Keep it short/, 'the first note went with the issue');
    const tree = s1.project;
    // the Git panel of the work tree: the two files, nothing of Kurultay's own folder – though it is there
    const before = await panel(tree);
    assert.deepEqual(before.files.map((f) => f.path).sort(), ['RANGE.md', 'src/range.js']);
    assert.ok(existsSync(join(tree, '.kurultay')), 'Kurultay keeps its state of the work inside the work tree');
    assert.equal(before.branch, undefined, 'Manual: no branch while it is worked on');
    // the developer stages both and commits in the panel: asked on which branch, with a ready name
    const g = await gitOf('ABC-70');
    const both = ['RANGE.md', 'src/range.js'];
    const q = await g.commit(both, 'docs: say the range of clamp');
    assert.deepEqual([q.ok, q.ask?.name, q.ask?.on], [false, 'kurultay/ABC-70', 'main']);
    const c = await g.commit(both, 'docs: say the range of clamp', { name: 'docs/ABC-70-clamp-range' });
    assert.equal(c.ok, true);
    assert.deepEqual([c.status.files, c.status.branch, c.status.flow.push.text], [[], 'docs/ABC-70-clamp-range', 'Push 1'], 'nothing left to commit');
    // Create merge request: their commit is the work – nothing is asked
    const m = await g.request();
    assert.deepEqual([m.ok, m.ask], [true, undefined], m.error);
    const v = await view('ABC-70');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const on = onServer('docs/ABC-70-clamp-range', 'main');
    assert.deepEqual(on.commits, ['docs: say the range of clamp'], 'their commit as they wrote it – nothing more');
    assert.deepEqual(on.files, ['RANGE.md', 'src/range.js']);
    const mr = fake.mrs.find((m) => m.source_branch === 'docs/ABC-70-clamp-range');
    assert.ok(mr, 'the merge request is opened');
    assert.equal(mr.target_branch, 'main');
    assert.equal(mr.title, 'docs: say the range of clamp', 'named by their commit');
    assert.match(mr.description, /RANGE\.md/);
    assert.ok(fake.comments.some((x) => x.key === 'ABC-70' && /merge_requests\/\d+/.test(x.body) && /docs\/ABC-70-clamp-range/.test(x.body)), 'the issue is told, with the branch');
  });

  it('the model does not answer: the developer is asked and picks another one, and the work goes on with it; a commit message of plain words goes out the Conventional Commits way, with the issue in it', async () => {
    await useModels(['mock-coder-strong', SECOND]);
    fake.issues.push(issue('ABC-71', 'Add a limit', 'Write src/limit.js with LIMIT = 10.'));
    ctl.script = (user, step, _last, model) => {
      if (!/ABC-71: Add a limit/.test(user)) return undefined;
      // the first model is down for this work: a server error every time
      if (model === 'mock-coder-strong') return { status: 503, error: 'the model server is overloaded' };
      return [write('src/limit.js', 'export const LIMIT = 10;\n')][step] ?? say('src/limit.js is written.');
    };
    const mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-71', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-71');
    await goOnWith(sid, () => session(sid), SECOND);
    const s1 = await turnsDone(sid, 1);
    const models = asked.slice(mark).filter((a) => /ABC-71/.test(a.user)).map((a) => a.model);
    assert.ok(models.includes('mock-coder-strong') && models.includes(SECOND), `the first model was asked, then the next: ${models.join(', ')}`);
    assert.notEqual(s1.turns[0].result?.status, 'failed', JSON.stringify(s1.turns[0].result));
    assert.equal(readFileSync(join(s1.project, 'src', 'limit.js'), 'utf8'), 'export const LIMIT = 10;\n', 'the work was done by the next model');
    // handed on: the commit gets its type and the issue, the merge request is named by it
    await handOn('ABC-71', { message: 'Add LIMIT' });
    const v = await view('ABC-71');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const on = onServer('kurultay/ABC-71', 'main');
    assert.deepEqual([on.commits, on.files], [['feat: Add LIMIT'], ['src/limit.js']]);
    assert.match(on.bodies[0], /^Refs: ABC-71$/m);
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-71')?.title, 'feat: Add LIMIT');
    await useModels(['mock-coder-strong']);
  });

  it('not what was wanted: the developer says more, the agent does it again; a 10 000-line file in the change – the Changes window opens at once, without Kurultay\'s folder; tried in the IDE from the work tree; then Create merge request with the developer\'s message', async () => {
    fake.issues.push(issue('ABC-72', 'Add the lookup table', 'Generate src/table.js with the squares of 0..9999.'));
    // the table is generated by a command of the agent (10 000 lines through the conversation would fill the model's window)
    const NL = 'String.fromCharCode(10)';
    const gen = (expr: string) => nodeCmd(`require('fs').writeFileSync('src/table.js','export const TABLE = ['+${NL}+Array.from({length:10000},(_,i)=>'  '+(${expr})+',').join(${NL})+${NL}+'];'+${NL})`);
    let round = 0;
    ctl.script = (user, step) => {
      if (/ABC-72: Add the lookup table/.test(user)) return [runCmd(gen('i*2'))][step] ?? say('The table is in src/table.js.');
      if (/^Not doubles – squares/.test(user)) {
        round++;
        return [runCmd(gen('i*i')), write('repro.js', 'console.log(1)\n')][step] ?? say('Squares now.');
      }
      return undefined;
    };
    // a project open on this computer, in a work tree of its repository (the developer's own folder stays theirs)
    const local = localProject(bare);
    await svc.call('jira.run', { key: 'ABC-72', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid = await conversationOf('ABC-72');
    // Manual: the agent asks before it runs a command – the developer allows it
    await allowWhenAsked(sid, /writeFileSync\('src\/table\.js'/);
    const s1 = await turnsDone(sid, 1);
    const tree = s1.project;
    assert.match(readFileSync(join(tree, 'src', 'table.js'), 'utf8'), /^ {2}2,$/m, 'doubles – not what the issue asked');
    // the developer says more: the agent does it again, in the same conversation and work tree
    await svc.call('sessions.send', { id: sid, text: 'Not doubles – squares, as the issue says.', mode: 'task' });
    await allowWhenAsked(sid, /i\*i/);
    const s2 = await turnsDone(sid, 2);
    assert.equal(round > 0, true);
    assert.equal(s2.project, tree);
    const now = readFileSync(join(tree, 'src', 'table.js'), 'utf8');
    assert.match(now, /^ {2}9801,$/m);
    assert.equal(now.split('\n').length, 10_003);
    // the Changes window, before anything is committed: every changed file at once – the 10 000 lines – and nothing of .kurultay
    const t0 = Date.now();
    const { diff } = (await svc.call('git.diff', { project: tree })) as { diff: string };
    assert.ok(Date.now() - t0 < 5000, `the Changes window took ${Date.now() - t0} ms`);
    assert.match(diff, /src\/table\.js/);
    assert.ok(!/\.kurultay\//.test(diff), 'Kurultay\'s folder is not among the changes');
    const files = (await panel(tree)).files.map((f) => f.path);
    noKurultay(files, 'the Git panel');
    assert.deepEqual(files.sort(), ['repro.js', 'src/table.js'], JSON.stringify(s2.turns[1].result));
    assert.equal(diff.split('\n').filter((l) => /^\+ {2}\d+,$/.test(l)).length, 10_000, 'the 10 000 lines are in the Changes window');
    // tried in the IDE: the issue's Work tree is the folder the conversation works in – a whole project there, its
    // change in it; a build in it (a program of the IDE's, not Kurultay) sees the squares
    const folder = ((await view('ABC-72')) as unknown as { folder?: { path: string; kind: string } }).folder;
    assert.deepEqual(folder, { path: tree, kind: 'tree' });
    assert.ok(existsSync(join(tree, 'package.json')) && existsSync(join(tree, 'src', 'mathutil.js')), 'the whole project is there to build');
    const built = execFileSync(process.execPath, ['--input-type=module', '-e', "const { TABLE } = await import('./src/table.js'); console.log(TABLE.length, TABLE[99]);"], { cwd: tree, encoding: 'utf8' }).trim();
    assert.equal(built, '10000 9801');
    // the table ticked, the throwaway check left out, the developer's own message
    await handOn('ABC-72', { files: ['src/table.js'], message: 'feat: add the table of squares\n\nGenerated for 0..9999.' });
    const v = await view('ABC-72');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const on = onServer('kurultay/ABC-72', 'dev');
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-72')?.target_branch, 'dev', 'to the branch the folder was on');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'the developer\'s folder stays on its branch');
    assert.deepEqual([on.commits, on.files], [['feat: add the table of squares'], ['src/table.js']]);
    assert.match(on.bodies[0], /^Generated for 0\.\.9999\.$/m);
    assert.match(on.bodies[0], /^Refs: ABC-72$/m);
    assert.equal(git(bare, 'show', 'kurultay/ABC-72:src/table.js').split('\n').length, 10_002, 'all of it on the server (the last newline trimmed by the read)');
    assert.ok(existsSync(join(tree, 'repro.js')), 'what was left out stays in the work tree');
  });

  it('In project: the work is done in the developer\'s folder – the project their IDE has open builds it as it is done; their own changes stay theirs; the first Commit makes the branch there', async () => {
    fake.issues.push(issue('ABC-73', 'Add a step', 'Write src/step.js with STEP = 5.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-73: Add a step/.test(user) ? [write('src/step.js', 'export const STEP = 5;\n')][step] ?? say('src/step.js is written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-73', source: { kind: 'local', dir: local, inPlace: true }, mode: 'manual' });
    const sid = await conversationOf('ABC-73');
    await turnsDone(sid, 1);
    assert.equal((await session(sid)).project, local);
    // the IDE's build in the folder it has open sees the work at once
    assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', "const { STEP } = await import('./src/step.js'); console.log(STEP);"], { cwd: local, encoding: 'utf8' }).trim(), '5');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'still on their branch');
    assert.deepEqual((await (await gitOf('ABC-73')).status()).files.map((f) => f.path).sort(), ['DEV.md', 'mine.txt', 'src/step.js'], 'their own changes are listed – to leave out');
    await handOn('ABC-73', { files: ['src/step.js'] });
    const v = await view('ABC-73');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/ABC-73');
    assert.deepEqual(onServer('kurultay/ABC-73', 'dev').files, ['src/step.js']);
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md'], 'their changes stay, not committed');
    assert.ok(!existsSync(join(local, '.kurultay')));
  });
});
