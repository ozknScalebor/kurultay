import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { tmpProject } from '../helpers.js';
import { bare, ctl, fake, git, issue, lines, localProject, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * Commit and Push in the Git panel of a Jira issue: the commit that asks for a branch In project, the push that asks
 * where it goes in a work tree, the one that ends the work, and a server that refuses the SSH key. The corner cases
 * are in test/jira/worktree-push.test.ts.
 */

useJiraKit();

type Answer = { ok: boolean; error?: string; auth?: string; host?: string; confirm?: { branch: string; suggest?: string } };
type Info = { on?: string; ahead: number; branch: string; mr: boolean };
const info = (key: string) => svc.call('jira.finishInfo', { key }) as Promise<Info>;
const push = (key: string, to: Record<string, unknown>) => svc.call('jira.push', { key, ...to }) as Promise<Answer>;
const subjects = (range: string, cwd = bare) => git(cwd, 'log', '--format=%s', range).split('\n').filter(Boolean);

/** a Manual work whose agent wrote src/one.js; returns the folder it is done in */
async function start(key: string, source: Record<string, unknown>): Promise<string> {
  fake.issues.push(issue(key, `Work of ${key}`, 'Write src/one.js.'));
  ctl.script = (user, step) => (user.includes(`${key}: Work of ${key}`) ? (step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/one.js', content: 'export const ONE = 1;\n' } } } : { content: 'Written.' }) : undefined);
  await svc.call('jira.run', { key, source, mode: 'manual' });
  const sid = await until(async () => (await view(key)).session, 60_000, 'the conversation');
  const s = await until(async () => {
    const x = await session(sid);
    return !x.running && x.turns[0]?.result ? x : undefined;
  }, 60_000, 'its first turn');
  git(s.project, 'config', 'user.name', 'Dev');
  git(s.project, 'config', 'user.email', 'dev@example.com');
  return s.project;
}
async function commit(key: string, project: string, more: Record<string, unknown> = {}): Promise<Answer> {
  await svc.call('git.stage', { project, paths: ['src/one.js'] });
  return (await svc.call('git.commit', { project, issue: key, message: 'feat: one', ...more })) as Answer;
}

describe('Commit and Push in the Git panel of a Jira issue', () => {
  it('In project: Commit asks while the folder is on the branch the work started from; the new branch is the one handed on, the old one stays as it was', async () => {
    const local = localProject(bare);
    git(local, 'update-ref', 'refs/remotes/origin/kurultay/ABC-81', 'HEAD');
    const from = git(local, 'rev-parse', 'dev');
    await start('ABC-81', { kind: 'local', dir: local, inPlace: true });
    const asked = await commit('ABC-81', local);
    assert.deepEqual([asked.ok, asked.confirm?.branch, asked.confirm?.suggest], [false, 'dev', 'kurultay/ABC-81-2']);
    await svc.call('git.branch', { project: local, name: 'mine/one', issue: 'ABC-81' });
    assert.equal((await commit('ABC-81', local)).ok, true);
    const i = await info('ABC-81');
    assert.deepEqual([i.on, i.ahead], ['mine/one', 1]);
    await svc.call('jira.finish', { key: 'ABC-81', branch: i.branch, files: [] });
    await settled('ABC-81');
    assert.equal((await view('ABC-81')).row.state, 'mr', lines((await view('ABC-81')).log).join('\n'));
    assert.deepEqual([git(local, 'rev-parse', 'dev'), subjects('dev..mine/one', local)], [from, ['feat: one']]);
  });

  it('a work tree: Push to a new branch goes on with the work; straight to the target with "The work is done" ends it, no merge request', async () => {
    git(bare, 'branch', 'push-target', 'dev');
    const local = localProject(bare);
    git(local, 'stash', '-u', '-q');
    git(local, 'switch', '-q', '-c', 'push-target', 'origin/push-target');
    const tree = await start('ABC-82', { kind: 'local', dir: local });
    assert.equal((await commit('ABC-82', tree)).ok, true, 'not asked in a work tree');
    await assert.rejects(() => push('ABC-82', { branch: 'dev' }), /a branch dev is there already/);
    const to = await push('ABC-82', { branch: 'mine/pushed' });
    assert.equal(to.ok, true, to.error);
    assert.deepEqual(subjects('push-target..mine/pushed'), ['feat: one']);
    assert.equal((await view('ABC-82')).row.state, 'yours');
    const done = await push('ABC-82', { direct: true, finish: true });
    assert.equal(done.ok, true, done.error);
    await settled('ABC-82');
    const v = await view('ABC-82');
    assert.deepEqual([v.row.state, v.row.mr], ['mr', undefined], lines(v.log).join('\n'));
    assert.deepEqual(subjects('dev..push-target'), ['feat: one']);
    assert.equal(fake.mrs.filter((m) => m.source_branch === 'mine/pushed').length, 0);
  });

  it('the server refuses the SSH key: Push and Create merge request ask for the passphrase, and the work stays with the person', { skip: process.platform === 'win32' && 'a shell script as ssh' }, async () => {
    const was = process.env.GIT_SSH_COMMAND;
    const script = join(tmpProject({}, { prefix: 'k-ssh-no-' }), 'ssh.sh');
    writeFileSync(script, '#!/bin/sh\necho "git@127.0.0.1: Permission denied (publickey,password)." >&2\nexit 255\n');
    chmodSync(script, 0o755);
    process.env.GIT_SSH_COMMAND = script;
    try {
      const local = localProject(bare);
      git(local, 'remote', 'set-url', 'origin', 'git@127.0.0.1:team/app.git');
      const tree = await start('ABC-83', { kind: 'local', dir: local });
      assert.equal((await commit('ABC-83', tree)).ok, true);
      const p = await push('ABC-83', { direct: true });
      assert.deepEqual([p.ok, p.auth, p.host], [false, 'ssh', '127.0.0.1'], JSON.stringify(p));
      const f = (await svc.call('jira.finish', { key: 'ABC-83', branch: 'mine/ssh', files: [] })) as Answer;
      assert.deepEqual([f.ok, f.auth, f.host], [false, 'ssh', '127.0.0.1'], JSON.stringify(f));
      assert.equal((await view('ABC-83')).row.state, 'yours');
      await svc.call('jira.stop', { key: 'ABC-83' });
      await settled('ABC-83');
    } finally {
      if (was === undefined) delete process.env.GIT_SSH_COMMAND;
      else process.env.GIT_SSH_COMMAND = was;
    }
  });
});
