import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, localProject, prompts, settled, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, branchOf, changes, kurultayClone, merging, next, ok, onServer, push, run, sourceOf, stopped, subjects, ten, write } from './jira-branch-kit.js';

/**
 * What a run does not throw away: a merge the person has open in their folder, a commit of others the agent took off the
 * branch, the work of a run that failed on its way (desktop-jira-others-push.test.ts, the rest).
 */
useJiraKit();

describe('nothing of anybody goes', () => {
  for (const place of ['In project', 'Git'] as const) it(`${place}: stopped before anything was committed – Run again takes theirs in, and does not tell them as the work's`, async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    stopped(w.key);
    assert.equal((await run(w.key, sourceOf(place, local))).state, 'paused');
    push(w.branch, 'fix: of the mate', { 'mate.txt': 'mate\n' });
    agent(w.key, ['src/half.js', 'export const half = 2;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'fix: of the mate', 'feat: Add numbers']);
    assert.match(fake.comments.filter((c) => c.key === w.key).at(-1)!.body, /Changed files: \{\{src\/half\.js\}\}$/m);
  });

  it('In project: a merge the person has open – a new wish does not begin over it, and the folder is not switched away from it', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    push('dev', 'chore: on dev', { [`${w.key}-dev.txt`]: 'dev\n' });
    git(local, 'fetch', '-q');
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    // (on the issue's branch; then on another one, where a conversation would go to the issue's)
    for (const [on, mode] of [[w.branch, 'auto'], ['dev', 'manual']] as const) {
      if (on === 'dev') {
        git(local, 'merge', '--abort');
        git(local, 'checkout', '-q', 'dev');
      }
      git(local, 'merge', '-q', '--no-ff', '--no-commit', 'origin/dev');
      const [was, asked] = [changes(local), prompts.length];
      await run(w.key, sourceOf('In project', local), mode);
      await settled(w.key);
      assert.match((await view(w.key)).row.detail, /^a merge is not finished in /, on);
      assert.deepEqual([branchOf(local), merging(local), changes(local), prompts.length], [on, true, was, asked]);
    }
    git(local, '-c', 'user.name=P', '-c', 'user.email=p@p', 'commit', '-qm', 'merge: dev');
    ok(await run(w.key, sourceOf('In project', local)));
    assert.match(prompts.at(-1)!, /# Follow-up[\s\S]*Count them, too\./, 'the wish is still asked for');
  });

  it('In project: git cannot write one of their files – what it left in the folder is named', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/list.txt', ten()]);
    ok(await run(w.key, sourceOf('In project', local)));
    push(w.branch, 'fix: of the mate', { 'aaa.txt': 'mate\n', 'src/list.txt': ten({ 1: 'mate' }) });
    // (as a file another program has open, on Windows)
    writeFileSync(join(local, '.git', 'info', 'attributes'), 'src/list.txt filter=no\n');
    for (const [k, v] of [['smudge', 'exit 1'], ['clean', 'cat'], ['required', 'true']]) git(local, 'config', `filter.no.${k}`, v!);
    agent(w.key);
    const r = await run(w.key, sourceOf('In project', local));
    assert.match(r.detail, /has new commits on the server, and git could not write all of them in .*What it had written is there now, not committed: .*aaa\.txt.* – put these back/s);
    assert.doesNotMatch(r.detail, /Nothing was changed/);
  });

  it('In project: the agent takes the last commit back, and it was theirs, taken in just before – it is not taken off the server; Run again has it here again', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    const back = (to: string) => (ctl.script = (user, step) => (user.includes(w.key) ? [{ content: '', toolCall: { name: 'run_command', args: { command: 'git reset -q --hard HEAD~1' } } }, write('src/b.js', `export const b = ${to};\n`)][step] : undefined));
    // (the folder's own changes would go with the agent's reset)
    git(local, 'stash', '-q');
    back('1');
    ok(await run(w.key, sourceOf('In project', local)));
    assert.equal(git(bare, 'diff', '--name-only', `dev...${w.branch}`), 'src/b.js', 'Kurultay\'s own is taken back');
    push(w.branch, 'fix: of the mate', { 'mate.txt': 'mate\n' });
    back('2');
    const r = await run(w.key, sourceOf('In project', local));
    assert.match(r.detail, /does not have the commits of others any more that the server has \("fix: of the mate" by Mate\)/);
    assert.equal(onServer(w.branch, 'mate.txt'), 'mate');
    agent(w.key);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual([onServer(w.branch, 'mate.txt'), onServer(w.branch, 'src/b.js')], ['mate', 'export const b = 2;']);
  });

  it('Git: nothing that was done goes when a run fails on the way – its commit refused by a hook, its push refused and only a comment added after it', async () => {
    const w = next();
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const hook = join(kurultayClone(), '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 });
    agent(w.key, ['src/a.js', 'export const a = 1;\nexport const b = 2;\n']);
    assert.match((await run(w.key, sourceOf('Git', ''))).detail, /^git commit failed \(1\): no/);
    rmSync(hook);
    // (committed now, with nothing left for the agent)
    ctl.script = (user) => { if (user.includes(w.key) && !subjects(w.branch).includes('fix: of the mate')) push(w.branch, 'fix: of the mate', { 'mate.txt': 'mate\n' }); return undefined; };
    assert.match((await run(w.key, sourceOf('Git', ''))).detail, /^somebody pushed to /);
    agent(w.key, ['src/a.js', '// two numbers\nexport const a = 1;\nexport const b = 2;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    assert.match(onServer(w.branch, 'src/a.js'), /export const b = 2;/);
  });
});
