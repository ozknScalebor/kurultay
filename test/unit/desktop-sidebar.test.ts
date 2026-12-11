import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { branchOf, sessionTag, type SessionData } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';

/** What the sidebar's work list shows of a project and a session: the branch, and what the last turn left. */

const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('desktop sidebar: the branch of a project folder', () => {
  it('the branch git is on, read from HEAD; a detached HEAD by its short commit; none without git', () => {
    const p = tmpProject({ 'a.txt': 'a' }, { prefix: 'k-branch-' });
    assert.equal(branchOf(p), undefined, 'no git');
    g(p, 'init', '-q', '-b', 'dev');
    assert.equal(branchOf(p), 'dev', 'a branch with no commit yet');
    g(p, 'add', '.');
    g(p, 'commit', '-qm', 'one');
    g(p, 'checkout', '-q', '-b', 'feature/remove-size');
    assert.equal(branchOf(p), 'feature/remove-size', 'a branch with a slash');
    const sha = g(p, 'rev-parse', 'HEAD').trim();
    g(p, 'checkout', '-q', '--detach');
    assert.equal(branchOf(p), sha.slice(0, 8));
  });
  it('a git worktree (.git is a file naming the real folder)', () => {
    const p = tmpProject({ 'a.txt': 'a' }, { prefix: 'k-branch-wt-' });
    g(p, 'init', '-q', '-b', 'main');
    g(p, 'add', '.');
    g(p, 'commit', '-qm', 'one');
    const wt = join(tmpProject({}, { prefix: 'k-branch-wt2-' }), 'tree');
    g(p, 'worktree', 'add', '-q', '-b', 'issue/ABC-7', wt);
    assert.equal(branchOf(wt), 'issue/ABC-7');
  });
  it('a broken .git (a file without gitdir, a folder without HEAD) is no branch, not an error', () => {
    const a = tmpProject({ '.git': 'nonsense' }, { prefix: 'k-branch-bad-' });
    assert.equal(branchOf(a), undefined);
    const b = tmpProject({}, { prefix: 'k-branch-bad2-' });
    mkdirSync(join(b, '.git'));
    assert.equal(branchOf(b), undefined);
    writeFileSync(join(b, '.git', 'HEAD'), 'garbage\n');
    assert.equal(branchOf(b), undefined);
  });
});

describe('desktop sidebar: what a session left', () => {
  const turn = (result: Record<string, unknown> | undefined, answer?: string) => ({ id: 't', text: 'x', mode: 'task', at: '', log: { kind: 'session', startedAt: 0, stages: [] }, todos: [], ...(answer ? { answer } : {}), ...(result ? { result } : {}) });
  const tag = (...turns: Array<ReturnType<typeof turn>>) => sessionTag({ turns } as unknown as Pick<SessionData, 'turns'>);
  const files = [{ path: 'a.js', added: 3, removed: 1 }, { path: 'b.js', added: 1, removed: 2 }];
  it('changes in the folder: their lines added and removed', () => {
    assert.equal(tag(turn({ status: 'done', files, applied: true })), '+4 −3');
  });
  it('the last turn with a result decides – a running turn after it does not', () => {
    assert.equal(tag(turn({ status: 'answered', files: [] }, 'In a.js.'), turn(undefined)), 'answer');
    assert.equal(tag(turn({ status: 'done', files, applied: true }), turn({ status: 'answered', files: [] }, 'Done before.')), 'answer');
  });
  it('discarded changes say so; changes not in the folder, or nothing at all, say nothing', () => {
    assert.equal(tag(turn({ status: 'done', files, applied: false, discarded: { at: '', restored: 2, kept: [] } })), 'discarded');
    assert.equal(tag(turn({ status: 'failed', files, applied: false })), undefined);
    assert.equal(tag(turn({ status: 'done', files: [] })), undefined);
    assert.equal(tag(), undefined);
  });
});
