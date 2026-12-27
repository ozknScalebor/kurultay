import assert from 'node:assert/strict';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, list, localProject, prompts, restartApp, SVC_OPTS, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, changes, next, ok, onServer, PLACES, push, run, sourceOf, subjects, treeOf, write } from './jira-branch-kit.js';

/**
 * More of desktop-jira-kept.test.ts (a file of its own: together they come near the time a file has): a tree that was set
 * back, files moved or deleted with git, what the agent left behind, a note nobody did.
 */
useJiraKit();

describe('what a Run finds, in what git and the agent left', () => {
  it('Git, a follow-up: the work tree was set back behind the merge request – the next Run goes on from the server, and nothing of it is lost there', async () => {
    const w = next();
    for (const f of ['one', 'two', 'three']) {
      if (f === 'three') git(treeOf(w.key), 'reset', '-q', '--hard', 'HEAD~1');
      agent(w.key, [`src/${f}.js`, `export const ${f} = 1;\n`]);
      fake.issues.find((i) => i.key === w.key)!.fields.description += `\nThen ${f}.`;
      ok(await run(w.key, sourceOf('Git', '')));
    }
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'feat: Then two', 'feat: Then three']);
  });

  for (const place of PLACES) it(`${place}: a file the agent moved or deleted with git is moved, or gone, in the merge request, too – and the next Run works`, async () => {
    const w = next();
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => `${w.key}-${x}.txt`) as [string, string, string, string];
    push('dev', 'chore: files', Object.fromEntries([a, b, c, d].map((f) => [f, `${f}\none\ntwo\nthree\n`])));
    const local = localProject(bare);
    const dir = () => (place === 'In project' ? local : place === 'Git' ? treeOf(w.key) : git(local, 'worktree', 'list').split('\n').map((l) => l.split(' ')[0]!).find((x) => x.endsWith(w.key))!);
    agent(w.key, ['src/b.js', 'export const b = 1;\n'], () => {
      git(dir(), 'mv', a, `moved-${a}`);
      renameSync(join(dir(), b), join(dir(), `moved-${b}`));
      git(dir(), 'add', '-A');
      git(dir(), 'rm', '-q', c);
      rmSync(join(dir(), d));
    });
    ok(await run(w.key, sourceOf(place, local)));
    const all = [`A\tmoved-${a}`, `A\tmoved-${b}`, 'A\tsrc/b.js', ...[a, b, c, d].map((f) => `D\t${f}`)];
    const there = () => git(bare, 'diff', '--name-status', '--no-renames', `dev...${w.branch}`).split('\n').sort();
    assert.deepEqual(there(), [...all].sort());
    // (what the person had there went into git's index with `git add -A`, and not into the commit)
    assert.deepEqual(changes(dir()), place === 'In project' ? ['A  mine.txt', 'M  DEV.md'] : []);
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/c.js', 'export const c = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual(there(), [...all, 'A\tsrc/c.js'].sort());
  });

  for (const how of ['written again on the server', 'merged by squash'] as const) it(`Git: a throwaway check the agent left in the work tree does not keep it on the old commits when they were ${how}`, async () => {
    const w = next();
    const own = `src/${w.key}.js`;
    agent(w.key, [own, 'export const a = 1;\n'], () => writeFileSync(join(treeOf(w.key), 'repro.js'), 'a check\n'));
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual(changes(treeOf(w.key)), ['?? repro.js']);
    if (how === 'merged by squash') {
      const iid = fake.mrs.findIndex((m) => m.source_branch === w.branch) + 1;
      fake.review.shas.set(iid, git(bare, 'rev-parse', w.branch));
      fake.review.merged.add(iid);
      push('dev', `feat: squash of ${w.key}`, { [own]: 'export const a = 2;\n' });
      await list(true);
      await until(async () => (await view(w.key)).row.state === 'merged' || undefined, 20_000, 'the merge');
    } else {
      git(bare, 'update-ref', `refs/heads/${w.branch}`, 'dev');
      push(w.branch, 'feat: of the mate', { [own]: 'export const a = 2;\n' });
    }
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const merged = how === 'merged by squash';
    assert.deepEqual([git(bare, 'rev-list', '--count', `dev..${w.branch}`), git(bare, 'diff', '--name-only', `dev...${w.branch}`).split('\n'), onServer(w.branch, own)], [merged ? '1' : '2', [...(merged ? [] : [own]), 'src/b.js'].sort(), 'export const a = 2;']);
  });

  for (const staged of [false, true]) it(`Git: stopped, and after Resume there is only a comment${staged ? ' (with git add)' : ''}: it is said not to be handed on, and no later Run does`, async () => {
    const w = next();
    const file = 'src/mathutil.js';
    ctl.script = (_user, step) => {
      if (step === 1) void svc.call('jira.stop', { key: w.key });
      return [write(file, `// a word\n${onServer('dev', file)}\n`), { content: '', toolCall: { name: 'crash', args: {} } }][step];
    };
    assert.equal((await run(w.key, sourceOf('Git', ''))).state, 'paused');
    if (staged) git(treeOf(w.key), 'add', '-A');
    agent(w.key);
    const r = await run(w.key, sourceOf('Git', ''));
    assert.equal(r.state, 'nochange', r.log.join('\n'));
    assert.ok(r.log.some((l) => /the change touched only comments \(src\/mathutil\.js\)/.test(l)), r.log.join('\n'));
    assert.deepEqual(changes(treeOf(w.key)), []);
  });

  it('Git: the list was read just before the description changed, and the Run is quick: the issue is done, not "the description changed"', async () => {
    const was = SVC_OPTS.issueReadMs;
    // (as long as the app keeps what it read: longer than this run takes)
    SVC_OPTS.issueReadMs = undefined;
    try {
      await restartApp();
      const w = next();
      agent(w.key, ['src/a.js', 'export const a = 1;\n']);
      ok(await run(w.key, sourceOf('Git', '')));
      await list(true);
      fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
      agent(w.key, ['src/b.js', 'export const b = 1;\n']);
      ok(await run(w.key, sourceOf('Git', '')));
    } finally {
      SVC_OPTS.issueReadMs = was;
      await restartApp();
    }
  });

  for (const cleaned of [false, true]) it(`Git: a note of a run whose agent died ${cleaned ? 'and was cleaned ' : ''}waits, and the next Run gives it to the agent`, async () => {
    const w = next();
    const note = async () => ((await svc.call('goals.list', { key: w.key })) as { goals: Array<{ state: string }> }).goals.map((g) => g.state);
    await svc.call('goals.add', { key: w.key, text: 'Blue, please' });
    ctl.script = (_user, step) => [write('src/a.js', 'export const a = 1;\n'), { content: '', toolCall: { name: 'crash', args: {} } }][step];
    assert.equal((await run(w.key, sourceOf('Git', ''))).state, 'failed');
    if (cleaned) await svc.call('jira.clean', { key: w.key });
    assert.deepEqual(await note(), ['waiting']);
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual([prompts.at(-1)!.split('Blue, please').length - 1, await note()], [1, ['done']]);
  });
});
