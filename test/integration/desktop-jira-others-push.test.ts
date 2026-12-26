import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, localProject, prompts, svc, useJiraKit } from '../jira-modes-kit.js';
import { agent, branchOf, changes, kurultayClone, LOCAL, next, ok, onServer, PLACES, push, run, sourceOf, subjects, ten, THEIRS, write } from './jira-branch-kit.js';

/**
 * Somebody pushes to the branch of an issue while it is worked on, or before a follow-up: their commits stay on the
 * server and are taken in here. Nothing goes over them, and the person reads what happened and what to do.
 */
useJiraKit();

describe('somebody pushes to the branch of the issue', () => {
  for (const place of LOCAL) it(`${place}: before a follow-up, and the folder fetched it – their commit stays, the work goes on top of it`, async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    push(w.branch, 'fix: of the mate', { 'mate.txt': 'mate\n' });
    git(local, 'fetch', '-q');
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'fix: of the mate', 'feat: Add numbers']);
    assert.equal(git(bare, 'rev-list', '--merges', '--count', `dev..${w.branch}`), '0');
  });

  for (const place of PLACES) it(`${place}: while the agent works – nothing is pushed, the person reads why; Run again takes their commits in and sends both, in the same file too`, async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/list.txt', ten()]);
    ok(await run(w.key, sourceOf(place, local)));
    // (known here since: what is fetched is not what the work was made from)
    agent(w.key, ['src/list.txt', ten({ 10: 'the agent\'s' })], () => {
      push(w.branch, 'fix: of the mate', { 'src/list.txt': ten({ 1: 'the mate\'s' }), 'mate.txt': 'mate\n' });
      if (place !== 'Git') git(local, 'fetch', '-q');
    });
    const r = await run(w.key, sourceOf(place, local));
    assert.equal(r.state, 'failed');
    assert.match(r.detail, new RegExp(`^somebody pushed to ${w.branch}: .*Nothing was pushed, and nothing is lost – run it again: their commits are taken in first$`));
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'fix: of the mate']);
    // the agent has nothing left to do
    agent(w.key);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual(subjects(w.branch).sort(), ['feat: Add numbers', 'feat: Add numbers', 'fix: of the mate']);
    assert.equal(onServer(w.branch, 'src/list.txt'), ten({ 1: 'the mate\'s', 10: 'the agent\'s' }).trim());
    assert.equal(w.mrs().length, 1);
    // (theirs are not told as the agent's work)
    assert.match(fake.comments.filter((c) => c.key === w.key).at(-1)!.body, /Changed files: \{\{src\/list\.txt\}\}$/m);
    if (place === 'In project') assert.deepEqual([branchOf(local), changes(local)], [w.branch, THEIRS]);
  });

  for (const place of ['In project', 'Git'] as const) it(`${place}: the same lines as the work – Run again says which file, and leaves the folder as it was; merged by hand there, it goes on`, async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/list.txt', ten()]);
    ok(await run(w.key, sourceOf(place, local)));
    agent(w.key, ['src/list.txt', ten({ 5: 'the agent\'s' })], () => push(w.branch, 'fix: of the mate', { 'src/list.txt': ten({ 5: 'the mate\'s' }) }));
    assert.equal((await run(w.key, sourceOf(place, local))).state, 'failed');
    const theirs = git(bare, 'rev-parse', w.branch);
    if (place === 'In project') git(local, 'checkout', '-q', 'dev');
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key);
    const r = await run(w.key, sourceOf(place, local));
    assert.equal(r.state, 'failed');
    assert.match(r.detail, new RegExp(`^${w.branch} has new commits on the server that do not go together with the ones here: both change src/list\\.txt\\. Nothing was changed – merge origin/${w.branch} into ${w.branch} in .* \\(git merge\\), then run it again$`));
    assert.equal(git(bare, 'rev-parse', w.branch), theirs);
    assert.deepEqual([branchOf(local), changes(local)], ['dev', THEIRS]);
    // by hand, where it was said
    const at = place === 'In project' ? local : / in (\S+) \(git merge\)/.exec(r.detail)![1]!;
    assert.equal(existsSync(resolve(at, git(at, 'rev-parse', '--git-path', 'MERGE_HEAD'))), false);
    if (place === 'In project') git(local, 'checkout', '-q', w.branch);
    assert.equal(branchOf(at), w.branch);
    assert.throws(() => git(at, '-c', 'user.name=P', '-c', 'user.email=p@p', 'merge', '-q', `origin/${w.branch}`), /./);
    writeFileSync(join(at, 'src', 'list.txt'), ten({ 5: 'both' }));
    git(at, '-c', 'user.name=P', '-c', 'user.email=p@p', 'commit', '-qam', 'merge: by hand');
    ok(await run(w.key, sourceOf(place, local)));
    assert.match(prompts.at(-1)!, /# Follow-up[\s\S]*Count them, too\./, 'what the issue said meanwhile is still asked for');
    assert.equal(onServer(w.branch, 'src/list.txt'), ten({ 5: 'both' }).trim());
    assert.ok(subjects(w.branch).includes('fix: of the mate'));
  });

  it('Git: after the run was stopped with a commit of the agent\'s own – Run again takes theirs in, and nothing of either goes', async () => {
    const w = next();
    agent(w.key, ['src/list.txt', ten()]);
    ok(await run(w.key, sourceOf('Git', '')));
    let tree = '';
    let stopped = false;
    ctl.script = (user, step) => {
      if (!user.includes(w.key) || stopped) return undefined;
      if (step === 0) return write('src/list.txt', ten({ 10: 'the agent\'s' }));
      stopped = true;
      tree = git(kurultayClone(), 'worktree', 'list', '--porcelain').split('\n').find((l) => l.startsWith('worktree ') && l.endsWith(w.key))!.slice(9);
      git(tree, 'add', 'src/list.txt');
      git(tree, '-c', 'user.name=Agent', '-c', 'user.email=a@a', 'commit', '-qm', 'feat: the agent\'s own');
      void svc.call('jira.stop', { key: w.key });
      return write('src/half.js', 'export const half = 1;\n');
    };
    assert.equal((await run(w.key, sourceOf('Git', ''))).state, 'paused');
    push(w.branch, 'fix: of the mate', { 'src/list.txt': ten({ 1: 'the mate\'s' }) });
    agent(w.key, ['src/half.js', 'export const half = 2;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const all = subjects(w.branch);
    assert.deepEqual([all.length, all.includes('fix: of the mate'), all.includes('feat: the agent\'s own')], [4, true, true], all.join(' | '));
    assert.equal(onServer(w.branch, 'src/list.txt'), ten({ 1: 'the mate\'s', 10: 'the agent\'s' }).trim());
    assert.equal(readFileSync(join(tree, 'src', 'half.js'), 'utf8'), 'export const half = 2;\n');
  });

  it('Work tree: stopped with an unfinished change in the file they changed – that is finished first and nothing goes over theirs; the next Run takes them in', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/list.txt', ten()]);
    ok(await run(w.key, sourceOf('Work tree', local)));
    let stopped = false;
    ctl.script = (user, step) => {
      if (!user.includes(w.key) || stopped) return undefined;
      if (step === 0) return write('src/list.txt', ten({ 10: 'half' }));
      stopped = true;
      void svc.call('jira.stop', { key: w.key });
      return write('src/half.js', 'export const half = 1;\n');
    };
    assert.equal((await run(w.key, sourceOf('Work tree', local))).state, 'paused');
    push(w.branch, 'fix: of the mate', { 'src/list.txt': ten({ 1: 'the mate\'s' }) });
    agent(w.key, ['src/list.txt', ten({ 10: 'the agent\'s' })]);
    const r = await run(w.key, sourceOf('Work tree', local));
    assert.match(r.detail, /^somebody pushed to /);
    assert.ok(r.log.some((l) => /change what is not committed here \(src\/list\.txt\) – not taken in yet/.test(l)), r.log.join('\n'));
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'fix: of the mate']);
    agent(w.key);
    ok(await run(w.key, sourceOf('Work tree', local)));
    assert.equal(onServer(w.branch, 'src/list.txt'), ten({ 1: 'the mate\'s', 10: 'the agent\'s' }).trim());
  });
});
