/**
 * A Jira issue's life, more of it: Auto paused and resumed on another model, a Manual conversation moved to
 * another model, Manual work handed to Auto, the app closed and opened in the middle. After each: what the
 * server got – the branch, its commits, its files – and the merge request.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, idle, issue, repoUrl, restartApp, SECOND, session, settled, svc, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';

useJiraKit();

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}
const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
const src = () => ({ kind: 'git', repo: repoUrl(), target: 'main' });
const onServer = (branch: string) => ({
  commits: git(bare, 'log', '--format=%s', `main..${branch}`).split('\n').filter(Boolean),
  files: git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').filter(Boolean).sort(),
});
const turnsDone = (sid: string, n: number) =>
  until(async () => {
    const x = await session(sid);
    return !x.running && x.turns.length === n && x.turns[n - 1].result ? x : undefined;
  }, 60_000, `turn ${n}`).catch(async (e) => {
    const x = await session(sid);
    throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 50)} → ${t.result?.status}`).join(' | ')}`);
  });
const modelsOf = (re: RegExp, from = 0) => [...new Set(asked.slice(from).filter((a) => re.test(a.user)).map((a) => a.model))];

describe('Jira Auto: paused, resumed on another model', () => {
  it('Pause while the agent works; the Jira model changed in Settings; Resume goes on on the new one, on the same branch – one merge request with all of it', async () => {
    await useModels(['mock-coder-strong', SECOND]);
    await svc.call('settings.save', { values: { 'agents.jiraModel': 'mock-coder-strong' } });
    fake.issues.push(issue('ABC-41', 'Two parts', 'Write p1.txt and p2.txt.'));
    const held = gate();
    let resumed = false;
    ctl.script = (user, step) => {
      if (!/ABC-41/.test(user)) return undefined;
      if (!resumed) return step === 0 ? write('p1.txt', 'one\n') : step === 1 ? { ...write('p2.txt', 'never\n'), after: held.p } : undefined;
      return step === 0 ? write('p2.txt', 'two\n') : undefined;
    };
    await svc.call('jira.run', { key: 'ABC-41', source: src(), mode: 'auto' });
    await until(() => asked.filter((a) => /ABC-41/.test(a.user)).length >= 2, 60_000, 'its second step');
    assert.deepEqual(modelsOf(/ABC-41/), ['mock-coder-strong']);
    const sid = (await view('ABC-41')).session!;
    const tree = (await session(sid)).project;
    await svc.call('jira.stop', { key: 'ABC-41' });
    held.open();
    await idle();
    assert.equal((await view('ABC-41')).row.state, 'paused');
    assert.ok(existsSync(join(tree, 'p1.txt')));
    assert.throws(() => git(bare, 'rev-parse', '--verify', '-q', 'refs/heads/kurultay/ABC-41'), 'nothing pushed');
    // another model for the Jira work, then Resume
    await svc.call('settings.save', { values: { 'agents.jiraModel': SECOND } });
    resumed = true;
    const mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-41', source: src(), mode: 'auto' });
    await idle();
    assert.deepEqual(modelsOf(/ABC-41/, mark), [SECOND], 'the resumed work asks the new model only');
    assert.equal(readFileSync(join(tree, 'p2.txt'), 'utf8'), 'two\n');
    const on = onServer('kurultay/ABC-41');
    assert.deepEqual(on.files, ['p1.txt', 'p2.txt']);
    assert.equal(on.commits.length, 1);
    assert.equal(fake.mrs.filter((m) => m.source_branch === 'kurultay/ABC-41').length, 1);
    assert.equal((await view('ABC-41')).session, sid, 'the same conversation, its turns all there');
    await svc.call('settings.save', { values: { 'agents.jiraModel': '' } });
  });
});

describe('Jira Manual: another model in the middle of the conversation', () => {
  it('the conversation\'s model changed: its next message goes to that one; the work goes on in the same branch', async () => {
    fake.issues.push(issue('ABC-42', 'Model change', 'Write m1.txt.'));
    ctl.script = (user, step) => {
      if (/ABC-42: Model change/.test(user)) return step === 0 ? write('m1.txt', 'first\n') : undefined;
      if (/^Now m2/.test(user)) return step === 0 ? write('m2.txt', 'second\n') : undefined;
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-42', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-42')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    const first = modelsOf(/ABC-42: Model change/);
    assert.equal(first.length, 1);
    const other = first[0] === SECOND ? 'mock-coder-strong' : SECOND;
    await svc.call('sessions.setModel', { id: sid, model: other });
    const mark = asked.length;
    await svc.call('sessions.send', { id: sid, text: 'Now m2' });
    await turnsDone(sid, 2);
    assert.deepEqual(modelsOf(/^Now m2/, mark), [other]);
    await svc.call('jira.finish', { key: 'ABC-42' });
    await settled('ABC-42');
    assert.deepEqual(onServer('kurultay/ABC-42').files, ['m1.txt', 'm2.txt']);
  });
});

describe('Jira: Manual work handed to Auto', () => {
  it('Stop a Manual conversation, Run it Auto: it goes on in the same work tree and branch – the merge request has what both did', async () => {
    fake.issues.push(issue('ABC-43', 'Hand over', 'Write h1.txt and h2.txt.'));
    let auto = false;
    ctl.script = (user, step) => {
      if (!/ABC-43/.test(user)) return undefined;
      if (!auto) return step === 0 ? write('h1.txt', 'by hand\n') : undefined;
      return step === 0 ? write('h2.txt', 'by itself\n') : undefined;
    };
    await svc.call('jira.run', { key: 'ABC-43', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-43')).session, 60_000, 'the conversation');
    const s1 = await turnsDone(sid, 1);
    await svc.call('jira.stop', { key: 'ABC-43' });
    await settled('ABC-43');
    auto = true;
    await svc.call('jira.run', { key: 'ABC-43', source: src(), mode: 'auto' });
    await idle();
    const v = await view('ABC-43');
    assert.equal(v.row.state, 'mr', v.row.detail);
    assert.equal(v.session, sid, 'the same conversation');
    const s2 = await session(sid);
    assert.equal(s2.project, s1.project, 'the same work tree');
    assert.ok(s2.turns.length >= 2);
    const on = onServer('kurultay/ABC-43');
    assert.deepEqual(on.files, ['h1.txt', 'h2.txt']);
    assert.equal(on.commits.length, 1);
  });
});

describe('Jira Manual: the app closed in the middle', () => {
  it('closed and opened again: the issue is not "running"; Run opens the same conversation and work tree; Create merge request hands on what was done before and after', async () => {
    fake.issues.push(issue('ABC-44', 'Restart', 'Write r1.txt and r2.txt.'));
    ctl.script = (user, step) => {
      if (/ABC-44: Restart/.test(user)) return step === 0 ? write('r1.txt', 'before\n') : undefined;
      if (/^Then r2/.test(user)) return step === 0 ? write('r2.txt', 'after\n') : undefined;
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-44', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-44')).session, 60_000, 'the conversation');
    const s1 = await turnsDone(sid, 1);
    await restartApp();
    let v = await view('ABC-44');
    assert.notEqual(v.row.state, 'running', v.row.detail);
    assert.equal(v.manual, false);
    assert.equal(v.session, sid, 'its conversation is kept');
    await svc.call('jira.run', { key: 'ABC-44', source: src(), mode: 'manual' });
    await until(async () => (await view('ABC-44')).manual, 60_000, 'with you again');
    v = await view('ABC-44');
    assert.equal(v.session, sid);
    // its last turn ended well: nothing is sent by itself
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await session(sid)).turns.length, 1);
    await svc.call('sessions.send', { id: sid, text: 'Then r2' });
    const s2 = await turnsDone(sid, 2);
    assert.equal(s2.project, s1.project);
    await svc.call('jira.finish', { key: 'ABC-44' });
    await settled('ABC-44');
    assert.deepEqual(onServer('kurultay/ABC-44').files, ['r1.txt', 'r2.txt']);
  });

  it('closed while the agent worked: Run goes on where it stopped', async () => {
    fake.issues.push(issue('ABC-45', 'Cut', 'Write k1.txt and k2.txt.'));
    const held = gate();
    ctl.script = (user, step) => {
      if (/ABC-45: Cut/.test(user)) return step === 0 ? write('k1.txt', 'one\n') : step === 1 ? { ...write('k2.txt', 'never\n'), after: held.p } : undefined;
      if (/Go on with ABC-45 where you stopped/.test(user)) return step === 0 ? write('k2.txt', 'two\n') : undefined;
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-45', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-45')).session, 60_000, 'the conversation');
    await until(() => asked.filter((a) => /ABC-45: Cut/.test(a.user)).length >= 2, 60_000, 'its second step');
    await restartApp();
    held.open();
    const after = await session(sid);
    assert.equal(after.running, false);
    assert.notEqual(after.turns[0].result?.status, 'done', 'the turn did not end well');
    await svc.call('jira.run', { key: 'ABC-45', source: src(), mode: 'manual' });
    const s = await turnsDone(sid, 2);
    assert.match(s.turns[1].text, /Go on with ABC-45 where you stopped/);
    await svc.call('jira.finish', { key: 'ABC-45' });
    await settled('ABC-45');
    assert.deepEqual(onServer('kurultay/ABC-45').files, ['k1.txt', 'k2.txt']);
  });
});
