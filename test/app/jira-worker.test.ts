import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, gitOf, issue, lines, localProject, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * The Jira work's less common paths: a folder that stopped being a repository, In project going on after its merge
 * request (the folder switched to the issue's branch – or not, when a change of the person's would be lost), a change
 * of many files in the comment and the log, a server that opens the merge request but gives no link, a branch name
 * git cannot make.
 */

useJiraKit();

const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
const src = () => ({ kind: 'git', repo: repoUrl(), target: 'main' });

describe('Jira work: the less common paths', () => {
  it('a local folder that is no longer a git repository: the work does not start and says to choose the place again', async () => {
    fake.issues.push(issue('ABC-90', 'Gone repo', 'Write g.txt.'));
    const local = localProject(bare);
    await svc.call('jira.run', { key: 'ABC-90', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-90');
    rmSync(join(local, '.git'), { recursive: true, force: true });
    fake.issues.find((i) => i.key === 'ABC-90')!.fields.description += '\nMore.';
    await svc.call('jira.list', { refresh: true });
    // Run's window refuses it at once; a run of the place chosen before says it when it starts
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-90', source: { kind: 'local', dir: local }, mode: 'auto' }), /is not a git repository/);
    await svc.call('jira.run', { key: 'ABC-90' });
    await settled('ABC-90');
    const v = await view('ABC-90');
    assert.equal(v.row.state, 'failed');
    assert.match(v.row.detail, /is not a git repository – choose the place of the work again/);
  });

  it('In project, after its merge request: the next Run switches the folder to the issue\'s branch – unless a change of the person\'s would be lost, then it says what to do and the folder stays as it is', async () => {
    fake.issues.push(issue('ABC-91', 'Two rounds', 'Write r1.txt.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-91/.test(user) && /r2/.test(user) && step === 0 ? write('r2.txt', 'two\n') : /ABC-91/.test(user) && step === 0 ? write('r1.txt', 'one\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-91', source: { kind: 'local', dir: local, inPlace: true }, mode: 'auto' });
    await settled('ABC-91');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/ABC-91');
    // the person goes back to dev with their own work; the issue asks for more
    git(local, '-c', 'core.autocrlf=false', 'stash', '-u', '-q');
    git(local, 'checkout', '-q', 'dev');
    git(local, '-c', 'core.autocrlf=false', 'stash', 'pop', '-q');
    fake.issues.find((i) => i.key === 'ABC-91')!.fields.description += '\nAlso r2.';
    await svc.call('jira.list', { refresh: true });
    // a change of theirs to a file the branch has differently: git will not switch – said, nothing touched
    writeFileSync(join(local, 'r1.txt'), 'my own r1\n');
    await svc.call('jira.run', { key: 'ABC-91' });
    await settled('ABC-91');
    let v = await view('ABC-91');
    assert.equal(v.row.state, 'failed', lines(v.log).join('\n'));
    assert.match(v.row.detail, /could not switch to kurultay\/ABC-91 in .*(commit or put aside your changes there first|overwritten)/s);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'the folder stays as it is');
    // the person puts it aside: the next Run switches and goes on on the same branch
    rmSync(join(local, 'r1.txt'));
    await svc.call('jira.run', { key: 'ABC-91' });
    await settled('ABC-91');
    v = await view('ABC-91');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/ABC-91');
    assert.deepEqual(git(bare, 'diff', '--name-only', 'dev...kurultay/ABC-91').split('\n').sort(), ['r1.txt', 'r2.txt']);
  });

  it('a change of 25 files: the issue\'s comment names 20 and how many more; a server that opens the merge request but gives no link: the branch is named instead', async () => {
    fake.issues.push(issue('ABC-92', 'Many files', 'Write f01..f25.'));
    // (the files made by one command of the agent: a turn of the stand-in agent takes 20 steps at most)
    const make = "require('fs').mkdirSync('many',{recursive:true});for(let i=1;i<=25;i++)require('fs').writeFileSync('many/f'+String(i).padStart(2,'0')+'.txt',i+String.fromCharCode(10))";
    ctl.script = (user, step) => (/ABC-92/.test(user) && step === 0 ? { content: '', toolCall: { name: 'run_command', args: { command: `node -e "${make}"` } } } : undefined);
    fake.flags.noMrUrl = true;
    try {
      await svc.call('jira.run', { key: 'ABC-92', source: src(), mode: 'auto' });
      await settled('ABC-92');
    } finally {
      fake.flags.noMrUrl = false;
    }
    const v = await view('ABC-92');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const c = fake.comments.filter((x) => x.key === 'ABC-92').map((x) => x.body).join('\n');
    assert.match(c, /Changed files: \{\{many\/f01\.txt\}\}.*\{\{many\/f20\.txt\}\} \(\+5\)/);
    assert.doesNotMatch(c, /f21\.txt/);
    assert.ok(lines(v.log).some((l) => /merge request opened: branch kurultay\/ABC-92[^ ]* \(the server did not return a merge request link\)/.test(l)), lines(v.log).join('\n'));
  });

  it('a branch name git cannot make (it would sit under a branch already there): said at the commit – nothing committed, nothing pushed – and another name goes on to the merge request', async () => {
    fake.issues.push(issue('ABC-93', 'Bad name', 'Write b.txt.'));
    ctl.script = (user, step) => (/ABC-93: Bad name/.test(user) && step === 0 ? write('b.txt', 'b\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-93', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-93')).session, 60_000, 'the conversation');
    await until(async () => {
      const s = await session(sid);
      return !s.running && s.turns.length === 1 ? s : undefined;
    }, 60_000, 'the first turn');
    const g = await gitOf('ABC-93');
    // a branch "team/x" is there: "team" cannot be made beside it
    git(g.root, 'branch', 'team/x');
    await assert.rejects(() => g.commit(['b.txt'], 'feat: b', { name: 'team' }), /^Error: a branch team\/x is there: git cannot have team beside it – give another name$/);
    const st = await g.status();
    assert.deepEqual([st.flow.asks, st.files.map((f) => [f.path, f.staged])], [true, [['b.txt', true]]], 'nothing committed, asked again');
    assert.equal((await g.commit(['b.txt'], 'feat: b', { name: 'team/y' })).ok, true);
    assert.equal((await g.request()).ok, true);
    assert.equal((await view('ABC-93')).row.state, 'mr');
    assert.deepEqual([git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/team'), git(bare, 'show', 'team/y:b.txt')], ['team/y', 'b']);
  });

  it('Auto whose agent does not finish (it reaches its limit of steps): no commit, no push, no merge request, nothing on the issue – the reason in the app; Run again goes on from the work tree as it was and hands it all on', async () => {
    fake.issues.push(issue('ABC-94', 'Long work', 'Write w01..w21.'));
    const names = Array.from({ length: 21 }, (_, i) => `work/w${String(i + 1).padStart(2, '0')}.txt`);
    let second = false;
    // the first run writes a file a step, and its turn ends at the stand-in agent's 20 steps; the second writes the last and ends
    ctl.script = (user, step) => {
      if (!/ABC-94/.test(user)) return undefined;
      if (!second) return step < 20 ? write(names[step], `${step}\n`) : undefined;
      return step === 0 ? write(names[20], 'last\n') : { content: 'All 21 are written.' };
    };
    const comments = () => fake.comments.filter((c) => c.key === 'ABC-94');
    await svc.call('jira.run', { key: 'ABC-94', source: src(), mode: 'auto' });
    await settled('ABC-94');
    let v = await view('ABC-94');
    assert.equal(v.row.state, 'failed', lines(v.log).join('\n'));
    assert.match(v.row.detail, /the agent did not finish: .* reached its limit of steps before it ended its work/);
    assert.ok(lines(v.log).some((l) => /not handed on – .*nothing was committed, pushed or written on the issue – Run goes on from the work tree as it is/.test(l)), lines(v.log).join('\n'));
    assert.deepEqual(comments(), [], 'nothing on the issue');
    assert.equal(fake.mrs.filter((m) => /ABC-94/.test(m.source_branch)).length, 0, 'no merge request');
    assert.equal(git(bare, 'for-each-ref', 'refs/heads/kurultay/ABC-94'), '', 'nothing pushed');
    // Run again: the same work tree, its 20 files still there; the agent goes on, the whole work goes to one merge request
    second = true;
    await svc.call('jira.run', { key: 'ABC-94', source: src(), mode: 'auto' });
    await settled('ABC-94');
    v = await view('ABC-94');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.deepEqual(git(bare, 'diff', '--name-only', 'main...kurultay/ABC-94').split('\n').sort(), names);
    assert.equal(comments().length, 1, 'one comment: the merge request');
    assert.match(comments()[0].body, /merge_requests\/\d+/);
  });
});
